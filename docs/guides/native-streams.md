# Native timestamped activity streams (24.0 foundation)

The native stream foundation introduces activity-relative milliseconds and preserves supplied observations before
projection. FIT, GPX, TCX, Suunto DeviceLog JSON and Suunto SML activity imports now retain native observations and source evidence. Other import adapters,
lifecycle operations and versioned native JSON are available on built-in activities. Power coverage, observed work,
weighted average power, normalized power and mean maximal power curves use supported native intervals. Other calculations are migrating
in stages. Async FIT import loads
its parser and source-specific helpers on demand. Facade and direct named adapters preserve their established invocation contracts,
including synchronous JSON reads and route export capture.

## Creating and reading a native stream

```ts
import { Stream } from '@sports-alliance/sports-lib';

const hr = Stream.fromSamples('Heart Rate', [
  { time: 100, value: 117 },
  { time: 400, value: 118 },
  { time: 850, value: 119 },
  { time: 2100, value: 121 },
  { time: 2600, value: 122 }
]);

hr.getSamples();                                    // all five observations
hr.getData();                                       // [118, 119, 121, 122]
hr.getData({ resolution: 1000 });                    // [119, null, 122]
hr.getData({ resolution: 500 });                     // [118, 119, null, null, 121, 122]
hr.getData({ resolution: 1000, aggregation: 'average' }); // [118, null, 121.5]
```

`fromSamples` requires finite times in nondecreasing order. Duplicate timestamps retain input order and separate
identities. IDs are local to a stream recording revision. Supply unique string or integer IDs when you have them,
or use the automatically assigned numeric positions. A recording replacement advances the revision. `clone()`
retains the original recording revision and identities and owns its recording independently. Built-in clones may
share immutable observation columns until an owner explicitly replaces its recording.

Values retain genuine zero and nonfinite numbers. Supply `validity: 'invalid'` to preserve an explicit invalid
observation, including a supplied invalid null or finite value. A null with no specified validity is a missing
position. Consumers can inspect `origin` (`recorded`, `calculated`, `ibi-derived`, `repaired`, `edited`, or `unknown`).
Original data constructed with the legacy one-second constructor is marked `unknown`, and its empty grid slots are
omitted from original-observation reads. Historical arrays may already contain display fills or lost information.

`forEachSample((value, time, id, validity, origin, evidence) => ...)` traverses stored observations without creating
sample objects. Both native read methods accept inclusive `start` and exclusive `end` elapsed bounds. Native evidence
can include source and sensor identifiers, recording segment, source precision, acquisition position, counters,
coordinate quality, and explicit starting or ending intervals with millisecond durations. Stream-level timing
can hold a verified or nominal acquisition declaration and explicit discontinuities. The `getNativeSampling()`
layout is regular only if the stored timestamps can be exactly reconstructed from the start and period. Otherwise,
the stream retains a compact timestamp array. Recording frequency alone does not establish acquisition frequency.

The shared native calculation foundation uses exact activity bounds and the located timer events to identify active
segments. A leg-start timer marker uses the precise activity start. A timer event retains an exact recording-time override when its public seconds value cannot reproduce the source offset. A clipped original stop or restart can retain its observed boundary for HR even when the adjacent active interval was removed. An inherited paused state created by cropping does not establish an observed stop. HR point eligibility uses the retained unavailable range and its original endpoint inclusion. A collapsed clipped gap can exclude its retained point without introducing a structural break or any duration. Changes to observed HR endpoint eligibility invalidate HR-dependent results independently of the active-duration support. Resolving a timer timestamp edit retires its obsolete endpoint provenance. Explicit statistic generation and training-score evaluation must occur outside an unfinished coordinated edit or during its final recalculation. A nested mutating calculation is rejected before it can commit intermediate timing.
Native JSON, cloning, cropping and transfer preserve that precision independently of the selected streams. Aggregate timer totals and recording breaks do not locate pauses. Ordinary duration ownership uses the last
supplied field at an identical native timestamp, including zero and explicit invalidity. A missing field cannot replace a
supplied observation. HR and raw beat calculations retain their separate ownership policies. FIT, TCX and GPX
power streams retain distinct source rows with absent power fields in `omittedMeasurements` timing evidence, grouped by original recording segment. These
timestamps can corroborate the source row clock and break power support without creating observations or changing
other sensor selections. A genuinely sparse source recording with power on every original row is evaluated on its
own recording clock.

An ordinary point can support forward duration only within the active segment containing its timestamp. A reading obtained
during a pause cannot supply duration after resume, and a point at the activity endpoint has no forward duration. Explicit
starting or ending intervals use their recorded support, including retained crop bounds, clipped to their actual active
and activity-leg overlap. The original observation and its evidence remain independent of these calculation bounds.

The shared timing detector estimates periods from guarded four-interval spans and checks the surrounding recording clock.
It reconciles neighbouring irregularities together. When independent settled observations confirm recovered delivery,
calculation support is distributed equally across the actual original observations through the following settled timestamp.
Complete source-payload repetition is retained as diagnostic evidence, with the original measurements still available.

Verified acquisition positions use their rational source clock for exact calculation endpoints, separately from nominal
sampling declarations. Explicit recording breaks divide support without reducing timer-active duration. A credible recent
period can support an ordinary terminal point for at most one period and one second, clipped by the active recording boundary.
Unresolved timing, invalid evidence and ambiguous overlapping intervals leave unknown support. The shared timing results
retain the original observation identity and split contiguous runs at those boundaries before duration-based calculations.

## Compatibility and custom views

Existing `getData()` and `activity.getStreamData(type)` keep the legacy nearest-second grid. The boolean filtering
and time/duration overloads remain supported. Explicit sampling uses fixed buckets aligned to activity elapsed zero.
Range bounds use `[start, end)` and return intersecting buckets, including partial boundary buckets. Only observations
inside the requested range contribute. With no end, all buckets through the final stored position are included.

Aggregation is `first`, `last` (default), `average`, `min`, or `max` over valid finite observations. Custom sampling
ignores the optional historical stream filter and does not change original samples. Filling defaults to `none`.
`previous` holds the previous bucket value, and `linear` interpolates between two nonempty bucket values. Both respect
explicit invalid observations and structural discontinuities. A structural break inside the requested range suppresses previous filling across the preceding unresolved gap, even if a later valid observation is outside that range or absent. Previous fill limits the elapsed distance to the
previous observation, and linear fill limits the distance between its surrounding observations. `maxFillGap` is in
milliseconds. Omitting it leaves the additional gap limit unbounded. Requested views are limited to ten million slots.

Raw IBI keeps the existing beat-array compatibility reads, with explicit beat-ending or legacy cumulative timing
available through native reads. Ordinary sensor occupancy is independent of raw IBI.

## Read ownership and migration

Unfiltered compatibility and custom views are cached frozen arrays. Internal computations use a read-only recording access path and do not need to allocate or freeze a public view before calculating. The custom sampling overload and original-recording grid are typed read-only. Existing boolean overload signatures remain array-typed for consumer compatibility. Treat their contents as read-only. Attempting to write to a frozen view
throws in strict JavaScript. `setData(values)` is the explicit replacement operation for a legacy one-second stream.
`setDataAtIndex(index, value)` is the compatibility grid edit used by `Activity.addDataToStream()`. It validates nonnegative integer array positions before mutation and rejects raw IBI writes as well as native
streams with explicitly timestamped observations. Built-in native streams expose identity-based `updateSample(id, value, validity?)`,
`insertSample({ time, value, validity?, evidence? })`, `removeSample(id)` and `replaceSamples(samples)`. An insertion returns its
stable identity and follows any existing equal-time observations. Replacement inputs must be ordered; unknown or duplicate IDs,
invalid times and inconsistent validity reject the whole operation before the recording changes. Explicit insertion IDs must be unused;
replacement IDs must identify an existing observation. Omit an ID to create a new identity. A native recording reserves issued IDs
through removals, replacements and clones. Legacy `setData()` starts a new regular recording with its historical grid identities. An intentional correction retains
applicable source evidence and marks its origin `edited`. Zero remains distinct from explicit invalid or missing values. Use the
optional validity argument to represent a supplied invalid null. Unchanged identified observations in a replacement retain their
original identity and origin. Existing source evidence cannot be replaced under an existing identity. A value-only edit preserves its
source timestamp precision. A new or explicitly moved timestamp carries `SampleEvidence.timestampEdited` through native JSON
while retaining applicable original source evidence. Moving an identified observation retains source provenance but invalidates
its previous interval support. Structural providers can opt into these methods; legacy callers retain their existing contract.

Raw `IBIStream` edits operate on beat-ending times, retain the raw beat array and validate new supported intervals. Its historical
`setData()` replacement uses cumulative beat timing. A regular `Stream` with the IBI type remains the separate one-second
compatibility chart representation.

### Activity editing and recalculation

Built-in activities expose `hasStaleCalculations()`, `recalculate()` and `editAndRecalculate(callback)`. An edit through an attached
built-in stream invalidates generated dependent streams, compatibility fills and applicable activity, lap and event summaries.
Device-owned and independently supplied statistics retain their authority. The corresponding event reports stale calculations
while any of its activities awaits recalculation. For example:

```typescript
const power = activity.getStream('Power');
activity.editAndRecalculate?.(() => {
  power.updateSample?.(firstSampleId, 250);
  power.updateSample?.(secondSampleId, 275);
});
```

The callback must run synchronously. An unsuccessful edit, including an unsuccessful calculation, restores the prior recording,
its revision and references, existing cached reads, generated results and source timing associations. Coordinated operations
require library-owned streams. The snapshot covers library-owned activity membership, recordings, calculation instructions,
statistics and evidence associations. The optional methods on structural interfaces preserve source compatibility for external
providers. Arbitrary external objects or provider-side mutations require their own transaction mechanism.
Recognizable async callbacks are rejected before invocation. Returned promises are rejected as transaction results and observed to avoid unhandled rejections. Native and legacy JSON serialization of an activity being edited, including its containing event, is rejected during the unfinished callback. Serialize after the coordinated edit completes. Unrelated activities remain readable, and standalone stale snapshots retain their pending calculation evidence.
Do not schedule work that changes the activity beyond the callback’s synchronous lifetime. Nested coordinated operations and editing a different activity inside a callback are rejected. Standalone edits can be followed
by an explicit `recalculate()`. `addEvent()` and `setAllEvents()` attach independent timer events with their exact offsets. Only changes in effective located active support invalidate timer-dependent results. Explicit generation and standalone training-score evaluation compare against the effective timer support of the previous calculation before retaining generated results. A selective recording that retains generated geographic or counter-derived movement requires its original native coordinates or cumulative counter for an effective timer edit. If those sources are unavailable, a coordinated edit fails atomically and preserves the retained movement and its dependent pace streams. Native calculation metadata retains independent movement source requirements when recording columns are deliberately removed, including for summary-only reopening. Regeneration that replaces dependent summaries with supported results releases obsolete requirements. Distance, geographic distance and speed retain one current upstream source for each generated output family. A whole-recording transfer can copy a generated recording-derived moving duration independently of retained speed summaries. When needed, native calculation metadata records that duration’s original source as `movingTimeSource`; timer edits require the corresponding original recording until the generated duration is removed or replaced. A whole transfer of a generated aggregate of independent supplied lap moving times retains `movingTimeSource: "laps"` when the source lap rows are absent from the recipient. The aggregate remains independent of geographic policy changes and survives subsequent whole transfers. A later effective timer change uses the current supported inputs. Removing one calculated output retains that family’s source association while its other dependent summaries or streams survive, regardless of unrelated stream attachments. Explicitly clearing the streams disposes the retained movement families before any replacements are attached. A saved counter-credibility assessment does not establish a dependency for a generated result that no longer exists. Native restoration and regeneration reconcile the same surviving output families, including geographic summaries that coexist with independently supplied streams. A changed crop replaces a detached movement family only when the selected replacement supplies eligible movement intervals within that crop. Existing supported calculated intervals can instead be clipped while retaining their source association. Both paths regenerate dependent summaries on the activity and retained laps, including calculated pace streams when speed changes. Deliberately removing an attached input permits recalculation from remaining evidence. Complete supplied lap moving summaries use precise native lap boundaries. Recalculation and whole transfer resolve the aggregate from the current attached supplied lap values. The native `movingTimeSource: "attached-laps"` association records a generated total that depends on a complete independent aggregate in this activity. If those lap values cease to provide a complete independent aggregate, recalculation retires the old total and uses the ordinary moving-time calculation. Older payloads can establish this association from their complete independent lap rows; a transferred aggregate with `movingTimeSource: "laps"` remains a detached result. Ineffective markers remain permitted. A pending direct timer-list mutation keeps its previous successful support in stale native JSON until the timer edit can be resolved or reversed. Incompatible retained precise offsets are rejected at attachment. `getAllEvents()` continues to expose the owned mutable event list. Edit held timer objects within `editAndRecalculate()` or call `recalculate()` after a direct mutation, before relying on generated results or serializing them. Legacy standalone stream disposal retains the last cached file-only training stress evaluation for summary-only callers. Explicit replacement and recalculation use the actual current inputs. Recalculation uses the existing compatibility calculations and preserves applicable raw timing.
Suunto edits to raw IBI re-evaluate the existing qualifying-beat HR source rule using the original recorded HR where available.
A held attached stream retains its activity, and an attached activity retains its parent events so subsequent edits can invalidate
their calculations. Removing a recording or activity ends that ownership association. Unreferenced activity/stream/event cycles
are collectable, including during repeated imports in a single asynchronous job.
The native calculation engine and versioned persistence remain subsequent milestones.

### Cropping, cloning, merging and transfer

`ActivityUtilities.cropTime(activity, startDate, endDate)` retains the historical inclusive one-second convention. A fractional
start advances to the first retained grid slot. This operation keeps the legacy display projection and invalidates generated
results when necessary. Independent historical summaries are still available to the caller for the legacy crop path. Native metadata identifies unchanged former-window timing summaries and retains the reconciled active duration of the current window, including located pauses. Newly supplied timer or pause evidence remains authoritative for reconciliation.

```typescript
activity.cropPrecise?.({ start: 1250.125, end: 40250.5 });
const copy = activity.clone?.();
const compatible = target.transferStreamsFrom?.(source);
target.transferStreamsFrom?.(source, { alignment: { offsetMs: 2000 } });
```

`cropPrecise` accepts finite millisecond offsets relative to the exact activity start, within its recording bounds. The operation
rebases the native recording and regenerates affected compatibility summaries inside one transaction. `getRecordingTimeline()`
retains the fractional Date-origin offset and exact start/end bounds. Those bounds use the native recording clock relative to
`activity.startDate` plus `originFractionMs`; an XML source can have a nonzero exact start even when its JavaScript Date is integral.
Absolute alignment compares the full exact clock. Source observations retain identity and provenance,
including ordered ties. Lifecycle rebasing uses decimal-safe shifts on the same numeric clock, retaining representable
fractional positions on both sides of a boundary without introducing a second timestamp representation. Cumulative Distance and GNSS Distance start at zero on the first retained valid original measurement;
its original source value remains in `SampleEvidence.sourceValue`. No new recorded point is inserted at a crop boundary.

An explicitly supported rate or beat can have a measurement timestamp outside the cropped window if the actual interval
overlaps it. `SampleEvidence.interval.durationMs` remains the original duration; `interval.support` contains the retained
start and end offsets relative to its original timestamp when support is clipped. Repeated crops intersect that support.
Raw IBI stays a beat array with original beat-ending identities. Existing one-second interval weights represent only durations
that fit unambiguous exact grid cells. Fractional or tied cells cannot donate a weight to a different projected value; the native
calculation engine will use the fractional evidence directly. Timer state at the start,
recording breaks, acquisition clocks, sensor counters and detached importer evidence retain their transformed positions. Credible cumulative or geographic movement intervals that cross a precise crop boundary retain calculated endpoint positions (`origin: 'calculated'`, `evidence.cropBoundary: true`). Cumulative counters rebase at the calculated cut while surviving original values remain available as `sourceValue`. An explicit counter value edit supplies a new current measurement, retaining its original identity and sensor metadata while retiring the prior rebasing value association. The boundary positions retain source continuity and enable later timer edits to reconstruct clipped movement. They do not establish original recorded coordinate endpoints or acquisition positions. A verified acquisition observation retains its original clock agreement when rebasing would otherwise change an exactly inclusive timestamp-precision decision. The verified clock retains its original offset and sequential lifecycle shifts; raw source positions that cannot be recovered exactly by reversing those shifts retain their original timestamp. Native admission validates exact forward replay and compares declared timestamp precision in original decimal units. Changing acquisition positions revokes verified timing. An intact observation that depends on its original projected position for source-segment admission retains validated source-clock provenance. After verification is revoked, other original points crop on their raw timestamps. Explicit intervals are clipped using the same verified acquisition bounds as calculation, including unavailable readings whose interval evidence must survive a later restoration. A declared point break keeps its boundary semantics when a transfer introduces an adjacent uncovered range. Point breaks inside an unavailable range remain source evidence and cannot create eligible observations inside that range. The original extent of a clipped positive discontinuity is retained once in its `originalBounds`. An unobserved active boundary at the start or end of a transferred pause uses a null original endpoint. Duration calculations continue using the clipped gap, while HR point eligibility uses its original strict interior, preserving genuinely observed touching boundaries. The geographic Date-range API projects a known activity endpoint identically as a lower or upper bound, while a complete submillisecond recording remains queryable even when its projected Dates coincide. Retained support can extend outside the raw timestamp orientation only when the original verified acquisition interval contains it, including after clock revocation. When a fractional shift cannot be exactly reconstructed from relative offsets, `interval.support.preciseBounds` retains the exact current recording endpoints. Native admission checks their association with the relative offsets and original bounds. Explicit support also stays within its owning source segment. Recorded HR can retain an eligible anchor when its measurement interval closes at the crop boundary. Independent cumulative counter sections rebase separately after resets, preserving original alternate values and interruptions, including clock conflicts whose original members are removed by a crop. Inferred counter origin boundaries remain distinct from explicit source breaks, allowing rebased sections to be reconciled from preserved original values after an ownership edit. An independently rebased numeric origin remains identifiable when its anchor is edited or unavailable. A validity change alone does not move the counter origin. The same reconciliation applies to removed invalid owners when the retained evidence establishes their relative basis. A subsequent crop retains an explicitly edited relative counter as `relativeCounterValue` when rebasing its measurement, preserving its supplied eligibility and edited origin without claiming that value was an original raw counter reading. A new measurement edit retires that association. Missing fields are ignored while invalid supplied fields interrupt continuity; changing an interruption to a missing field can reconnect independently supported counter sections. Removing the carrier of a declared break from a surviving tied counter group preserves that group’s break, while invalid nonfinite readings retain their validity and numeric representation without being stored as finite source values. A surviving conflicting observation or a detached non-owning tied alternative retains its original identity, values and `movementCropRole` (`clock-conflict` or `non-owner`). This records the resolved source relationship from the original verified clock. A later crop cannot turn it into new movement evidence. Editing an alternative value or replacing the observation timestamp retires its obsolete role. A partial
precise crop resolves its active duration only when the original located timer support agrees with independently supplied timing,
or when no independent timing contradicts the located support. A redundant start event cannot locate an unreported pause. A legacy crop retains unresolved timing when the source totals contradict the original timer support. Generated crop Timer, Duration, Elapsed and Pause values are tracked separately from subsequent independently supplied evidence. Effective timer edits refresh the reconstructed timing from the retained native clock, including the underlying active duration of legacy crops. A later independently supplied current-window duration can resolve an unresolved crop when it agrees with located timer support. Native reopening verifies the reconstructed duration against that support. Verified zero reconstructed active time prevents duration fallback unless an independently supplied positive timer takes precedence. Whole-recording transfer installs current source timing, including moving time and its ownership. An inherited immediate stop/restart on a partial transfer retains a zero-duration `sharedEndpoint` discontinuity. An observation there may close one measurement section and open the next. A genuine structural point break at the same timestamp retains its stronger interruption semantics. Inherited located stop timestamps remain with the recording for terminal rolling-window eligibility, including a stop at the exact source endpoint. They do not alter the receiving activity timer or its scoring duration. A located stop edit that changes an eligible shifted terminal rolling window refreshes the dependent calculated rolling results even when active duration is unchanged. Independent supplied summaries and unrelated measurement integrals retain their authority. It refreshes generated parent-event timing even when the located timer events are unchanged, retaining independently supplied event totals. Continuous GPX tracks use the same reconstructed clock regardless of timestamp precision.
Partial laps and incomplete swim lengths retain their original rows as `sourceLap` and `sourceLength`; the partial rows do not
inherit whole-window summary totals. Whole-range crops retain the original summary authority. Exact lap and length endpoints
are retained independently of Date rounding through repeated sub-millisecond crops and clones. Pool length identity and stroke
classification remain available. Historical JSON support
for this new in-memory source evidence is part of the upcoming versioned native serialization slice.
For native movement, tied coordinate components retain atomic row ownership even when an extra missing or repaired field
is present. An explicit source break still interrupts support when its field is missing. A timer edit affecting retained
generated movement requires complete movement evidence or explicit disposal of those outputs. Pending edits to the
mutable timer event list remain marked stale across native serialization until successfully recalculated. A corroborated counter defect is
assessed from the complete independent originals before cropping. Retained generated GNSS movement can preserve the selected
distance when coordinates are excluded; an independently edited speed cannot substitute for that evidence. Editing a generated
distance stream makes its new values an independent counter. Complete counter assessments are rechecked on reopening, including after a
whole-window crop. All counter associations bind the encoded original native observations and any retained generated fallback
movement. A crop that cannot reconstruct credible movement from its retained inputs fails atomically. Deliberate stream selection records which independent distance, GNSS-distance, or speed inputs were excluded. Activity and lap movement summaries retain their source requirements through native reopening and cloning. An unchanged bulk replacement of identified samples preserves the existing recording revision and calculation ownership. Located timer, moving and power coverage durations share
the same exact sum of their supported intervals. Coverage thresholds retain the reconstructed native duration unit for
active or elapsed time and compare independently supplied durations in their original seconds. Native swimming summaries distinguish cycle-and-timer estimates, activity lap
aggregates and independent recorded cadence. Movement changes refresh dependent estimates and lap aggregates, and retained
recorded sensor authority survives selective reopening.

Cloning preserves independently applicable source statistics, calibration, original recordings, recorded intervals, laps,
lengths and timer events. A merged event independently owns its cloned activities. Each keeps its native timeline and original
measurement IDs; merged activity IDs are newly assignable, and original source activity IDs are unchanged. Display filters
are transient and independently attachable. A clone does not inherit the source's active filter; the source and its filter are
unchanged. A shared terminal display value may be retained on the same logical timeline without adding measurement support.

`transferStreamsFrom` validates every replacement before replacing the target's streams and recalculating. Identical exact
activity timelines need no alignment. The `absolute` option preserves original absolute position; `relative` aligns the source
activity start to the target activity start; `{ offsetMs }` locates that start relative to the target's elapsed origin. Alignment
must place the complete source timeline inside the destination. An overlapping-only transfer requires an explicit crop first.
Whole-timeline transfers preserve source timer events, usable source duration evidence and detached sensor evidence. Partial
transfers retain the destination's timer timeline and carry original source pauses, recording bounds and discontinuities in the
transferred recording. The target's own unrelated summary authority remains independent, including source requirements for
retained movement summaries when their recordings were omitted during selection. Transfer attaches movement calculation
associations only for applicable incoming recording streams. A failed transfer restores its prior
streams, summaries, revisions, aliases and cached views. Structural providers without the library-owned transaction capability
can still use their historical stream APIs.

For confirmed running-pace exclusion instructions, a precise crop intersects each confirmed half-open time range with the
retained activity window and subtracts the crop start, discarding empty intersections. Explicit associations to retained native
observation IDs survive; excluded observations themselves are never removed or changed. Clones copy the instructions
independently, merges retain them on their respective activity timelines, and aligned transfer shifts source recording-dependent
instructions with the transferred recording. Obsolete destination recording-dependent instructions must be replaced with this
source set. Timeline-independent calibration remains independent. An unconfirmed
sport-consistency diagnostic never becomes an exclusion. Native JSON preserves these confirmed ranges for running pace scoring.


Filters receive detached arrays and may return an altered read result without affecting stored measurements.
`releaseCachedViews()` releases derived projections and custom views. A legacy one-second read can directly reuse
its protected original grid. Custom caching retains at most four views of at most 50,000 entries each. A request
larger than that is served without retention. Replacement invalidates cached views and legacy interval weights.

Standalone `stream.toJSON()` retains its historical shape and is a projected, lossy representation of a manually created
native stream. Use `stream.toJSON({ format: 'native' })` for schema version 1 recording data and reopen it with `EventImporterJSON.getStreamFromJSON`. Native data values retain their own timestamps, identities, validity, original source metadata and current revision. Any source-specific compatibility projection is labelled separately; active filters and prepared display fills are omitted. Raw IBI preserves its beat-ending clock or historical cumulative timing rather than becoming a regular chart. Native HR scoring uses the later eligible original reading on the fractional active clock. Explicit invalid readings interrupt coverage even among timestamp ties within a recording section. At a shared timestamp between distinct sections, one endpoint finishes its sequence and the next begins another. Interior HR calculation values are reconstructed from original omitted source rows after removing paused readings, with no extrapolation outside eligible endpoints. A computed normalized power records the otherwise eligible final rolling windows when needed to distinguish a real change in terminal support after selective reopening. An explicitly empty witness establishes that a stop-only edit cannot add or remove a shifted window. Older recordings without this evidence use their available original power observations or conservatively retire an unknown detached calculated result after a relevant stop change. Generated HR extrema use eligible original values, retaining valid duplicates and endpoints. Averages use guarded symmetric weights on the active clock, including the inclusive 1.5-period cap. Legacy grids with retained original values follow the same summary policy and preserve active rounded closing slots for extrema. Pool length-derived speed and HR use their explicit retained intervals, including fractional and lap overlap. Recorded pool HR retains its own point clock and cannot extend length-derived support. Swimming pace retains independent threshold calibration and the existing scoring formula. Native power scoring uses original measurement support. Legacy grid power extrema retain the rounded closing slot on an active endpoint, without extending measurement duration. GPX route calculation semantics retain their established behavior.


Native activity grade uses the selected credible movement path and original altitude observations. Within each uninterrupted section it prefers the closest eligible terrain pair to each elapsed second, with an exact distance observation resolving a tie. Interpolation is calculation-only and bounded by eligible distance endpoints. Median and low-pass altitude filtering and the existing 10-metre slope look-ahead operate on these selected pairs, independently of altitude summaries and compatibility views. The centered three-point activity median preserves the measured first and last heights of each section as input to the existing low-pass recurrence. Altitude statistics use eligible original heights on their resolved clock. For library-generated smoothed altitude, the closest eligible height to each elapsed second is filtered within each uninterrupted timer, source and distance section. An observed counter interruption starts a new height section even when it leaves only an isolated observation, with no eligible displacement step. Timer-induced displacement gaps do not establish additional counter interruptions. The selected height keeps its actual timestamp for lap membership. Start, end, arithmetic mean and extrema share that profile; ascent and descent apply the two-metre change threshold within each section. Independently supplied smoothed altitude uses its own eligible observations. A generated smoothing clone retains its original recordings and the compatibility display remains separate. True zero heights remain valid, while omitted altitude sources are required for an affected support edit. The generated altitude summaries retain an association when they use independently supplied smoothed altitude or a counter or coordinate path for section resets. Native selection preserves this source association. A transfer carries it only with a retained altitude recording or summary; unrelated transferred recordings cannot establish a dependency for newly attached heights. Complete earlier native recordings can establish the applicable source from their existing altitude and path evidence when the association was not yet written. An affected edit requires the actual recorded source; unrelated edits preserve the retained summaries, and an unavailable source cannot be replaced implicitly with raw altitude or another path. Ordinary legacy activity grids also filter the paired heights within each eligible section, independently of display smoothing. Independently supplied smoothed altitude retains authority. Calculated grades retain starting intervals at the actual selected timestamps. Endpoint-derived calculated intervals preserve their two represented support bounds during alignment, including fractional and rational clocks. Original supplied and calculated interval durations retain their values. If an aligned anchor and duration cannot prove the represented endpoints, exact retained support preserves the source anchor and its alignment shifts. Verified acquisition intervals use their existing source clock association. Retained earlier v1 intervals also admit exactly reachable bounds from the prior rule that anchored the supplied duration at a then-aligned acquisition position. This preserves existing support across subsequent alignments without widening the represented measurement. A changed precise crop or partial transfer regenerates terrain when the actual retained pairs support a result on the receiving clock and the receiving calculation policy enables it. Retained adjustments keep their original supported observations until the receiving calculation has usable speed and grade support for a replacement. Generated adjustment outputs record whether their smooth grade was supplied independently or derived from terrain. This association survives stream selection and native reconstruction. An empty reassessment of the available original terrain can retire terrain-derived adjustments, while an unrelated generated grade cannot disprove a detached supplied grade. Earlier payloads without the association retain their original supported observations when a replacement is unavailable. Generated movement rates and geographic distance recordings are rebuilt from their available original counter or paired geographic observations when receiving support changes. Regeneration retains the applicable source bounds, discontinuities and inherited timer stops. Replacing a destination timer with the donor’s existing timer does not itself change the donor’s recording support. Generated stream positions contribute to public Time but never establish original sensor display-fill occupancy. Explicitly editing a derived stream makes its edited observation eligible as an independent position without changing the source origin of untouched calculated observations. A generated legacy conversion keeps its regular grid recording and calculated origin through standalone clones and native JSON. Its origin witness contains only the explicitly edited cell identities, preserving calculated provenance for the remaining cells and supporting subsequent grid edits. A full grid replacement ends the previous calculated origin. A superseded imported fill clock cannot be reused when saving an edited activity. Nonexclusive imported fill clocks retain independently recorded occupied positions before generated outputs are prepared, including when those original streams are later selected out. Timer edits also keep that original adjusted recording when selection omitted the grade needed for a replacement. Generated summaries clip its intervals to the edited active support and can recover those observations when the pause is removed. Supplied grade values retain their own authority. A retained generated native grade requires the original altitude and distance evidence for an affected editing recalculation. A located timer support edit requires omitted original cadence, stroke-rate or vertical-speed measurements when a retained sensor-derived summary depends on them. The edit is rejected atomically if that evidence cannot be reproduced. Independent fields and cycle or lap estimates retain their own authority. Native Grade Adjusted Speed uses the intersection of eligible Speed and Grade Smooth intervals, retaining supported zero speed even without terrain. A genuine ordinary Speed observation at the exact closing boundary of supported grade may supply a compatibility display value. Sparse closing points retain their exact timestamps and values through crop, alignment and native JSON, including reproducible unit displays. Retained generated unit conversions are reprojected from an available aligned base when their former recording proves reproducible and their new projection differs. Replay of a declared conversion follows its retained parent across sport changes; new unit generation still follows the activity preferences. When separately available rate and pace parents can produce the same unit, optional `unitConversionParents` evidence records the selected parent. Native reconstruction checks the registered conversion and available original projection. A detached unit keeps its association through selection, and an independent replacement retires it. Editing the actual parent schedules that unit for regeneration from the current input, including after a pending native save or a sport change. Editing a competing source leaves the unit’s original parent intact. A pending edit whose actual parent was omitted cannot substitute a competing parent during recalculation, crop or transfer. Pending conversion evidence must agree with the parent edit, including when both parents previously produced the same unit values. Stream regeneration resolves that conversion’s pending marker independently of any remaining stale summaries. Native rebuild instructions retain the same meaning for earlier payloads without a competing-parent declaration. Native admission validates and counts these display points before selective reconstruction. They do not contribute additional native samples, source occupancy, interval duration, summary weights or durability input. Deliberate compatibility shaping retains its existing filtered calculation behavior. Grade and adjusted-speed summaries weight the actual interval durations within the activity or lap. Cadence, stroke rate and vertical speed use the same native timing and exact lap clipping. Cadence and stroke rate average positive supported rates and round once, with exact decimal weighting from the original interval boundaries resolving uncertain integer rounding boundaries; their eligible stationary values can establish a zero maximum. Native heart-rate summaries use exact original readings and clipped guarded pair weights to decide uncertain integer rounding boundaries. The exact replay accounts for cancellation between large absolute clock offsets while unrounded means retain their existing calculation. Signed vertical speed includes zero in its duration-weighted mean. Native Temperature and Absolute Pressure are averaged symmetrically between adjacent eligible observations within one active recording section. A detected gap at or above 1.5 established periods contributes one period of weight, distributed across the original pair for accurate lap clipping. Explicit intervals take precedence over the same support. No duration is inferred from a lone observation; without weighted support, the mean uses eligible uniquely timed point readings. Original duplicate readings and eligible terminal values remain available to extrema, and supplied summaries retain independent authority. A transferred source terminal also retains its original environmental observation and final adjacent pair whenever the receiving clock supports them. A crop or resumed section can retain an eligible original point with no remaining adjacent pair. Retained terminal stops or resumes qualify only at the recorded terminal, and ordinary stopped points remain unavailable across further alignment. It contributes only point extrema and, if no weighted interval exists, the observation mean. Eligible original endpoint and duplicate observations can affect extrema without adding duration. Explicit pool-length stroke-rate intervals own the metric independently of tied sensor readings; cycle-derived estimates remain distinct from observed-rate summaries. Changes to an independent timer total refresh generated pause time, cycle-based stroke rates and their dependent SWOLF estimates without changing recorded observations or located timer support. Generated activity moving time must still fit the current timer limit. Summary-only TCX speed averages use the current independent lap timers, refreshing their generated pace, speed units and SWOLF when the weighted source changes. Explicit recalculation refreshes generated speed and pace conversions and SWOLF from their current summary parents, including independent speed, pace or stroke-rate edits. Supplied conversions and SWOLF retain their own authority. Deliberately removing an attached summary parent retires its dependent generated results, including before a pending save; an already detached result without that parent does not establish a withdrawal. A located timer edit requires omitted native rate or environmental measurements when it changes the support of a retained generated activity or lap summary. An unchanged active section separated by an existing pause preserves the support of its lap summaries. Changing a retained terminal observation can also refresh the affected environmental summaries without changing active duration; an affected detached source is required for that edit. Removing a redundant retained boundary leaves summaries current when the ordinary active support already qualifies the observation. The display estimator and its two-decimal adjusted-speed values remain separate from physiological running-cost calculations.


### Activity and event JSON

`event.toJSON()` and `JSON.stringify(event)` produce native schema version 1. Reopen using `SportsLib.importFromJSON(payload)`; `EventImporterJSON.getActivityFromJSON` also accepts an individual activity. The schema version is independent of the package version. An unsupported native version or conflicting recording evidence is rejected. Retained pending timer support must describe ordered, nonoverlapping exact intervals consistent with its located stops and retained recording endpoints. A retained initial endpoint requires its corresponding stop when located stops are known. A pending date edit can change the current clock bounds. Adjacent active sections and an empty active timeline are valid. Unversioned historical activity and event arrays and stream dictionaries remain supported. Their original sample times and acquisition evidence are unknown unless specifically present in the input.

Use `event.toJSON({ format: 'legacy', onWarning: warning => { /* handle loss */ } })` for consumers requiring the previous one-second shape. Warnings describe applicable timing, identities, source evidence, invalidity, interval support, calculation evidence and confirmed exclusion losses. Legacy data cannot recreate high-frequency source evidence. Native data keeps source context and detached observations within `activity.streams`, allowing summary-only consumers to remove that property and reopen summary statistics without serializing source observation arrays elsewhere. Historical event summaries without an activity may omit either date. Unknown summary dates round-trip as `null` on JSON wire and an invalid `Date` in memory; no event recording clock or Unix-epoch date is inferred. Activity-bearing native recordings still require valid ordered dates.

Native serialization preserves original observations, edited revisions, source clocks, recorded and generated summary authority, exact lap/length boundaries, raw/legacy/1Hz IBI and selection evidence. Reproducible library-owned unit conversions and pace streams are regenerated only when the existing generator proves identical values from the retained inputs. Other streams, including source-dependent derived HR, interval-based speeds, distance, terrain results, historical values and selected conversions without their source stream, retain their recording and ownership. Finite summary values keep their existing stat keys; tagged nonfinite summary evidence distinguishes those values from absent stats and retains generated ownership. Historical unversioned imports continue to recover missing speed-derived summaries. The public `tss.enableHeuristicFallbacks` preference is retained when disabled, with historical native payloads defaulting to enabled. A pending policy change retains the prior setting alongside a generated running pace or MET fallback score until recalculation. Rolling pace-window evidence is validated with the applied policy and the complete original input. A selected recording retains omitted original pace input types, including terrain layers currently covered by higher-priority measurements, independently of parsing options and the saved score method, so replacing options, reopening or transferring recording support does not make that evidence appear complete. Omitted unused terrain layers do not prevent evaluating pace from the remaining complete support. Selection preserves terrain input identities across intermediate sports without reconstructing the omitted recordings. A newly supplied higher-priority terrain layer can support pace wherever it completely covers positive-speed intervals; omitted lower-priority measurements remain known in case a later edit exposes a gap. A raw selective import can only evaluate its available inputs and enabled fallback when additional terrain was never requested or constructed. Pace recalculation and hypothetical diagnostics require all potentially contributing measurements. Selection retains paused or stationary terrain because later edits can expose it. Selected original terrain identities do not establish where an omitted column supplied eligible observations. When available higher-priority layers do not establish complete support, a fresh calculation is therefore unavailable even if the original omitted layer happened to be idle. An unchanged, valid generated pace score retains its saved authority. Earlier partial recordings with unknown input scope remain conservative. No private parser-only physiological calibration is exported. Reprocessing from original source files is necessary to recover information missing from earlier one-second exports.

`activity.setConfirmedPaceExclusions([{ start: 100.25, end: 300.75 }])` records a confirmed half-open interval in elapsed milliseconds, on the clock returned by `getRecordingTimeline()`. Ranges must be finite, ordered, nonoverlapping and within the activity. `getConfirmedPaceExclusions()` returns immutable independent ranges. Keeping these instructions does not delete observations or change the timer or distance. Running pace scoring excludes their intersection with eligible support, restarts rolling windows at the exclusion boundaries, and retains the original coverage denominator and scoring duration. Changing confirmed instructions requires the recordings that support a retained generated pace score. A selective recording with an omitted required input rejects this edit atomically.

`getCalculationEvidence()` and `setCalculationEvidence()` expose versioned storage for unrounded aggregation inputs (`NativeAggregationEvidence`) and a compact `NativePowerCapacityWitness`. These records carry their calculation/recording association, provenance and support. A generated native power curve retains one qualifying witness when its short-duration anchors trigger the 3D capacity ratio check and an exact winning second has independent adjacent corroboration and acceptable original work shares. The witness stores original contributor identities and clipped support. Its integer-string `exactSupport` boundaries preserve rational acquisition times and exact work-share comparisons. Reopening with the power stream recomputes the original winning effort and checks the recording revision, active timer support and curve anchors. Subsequent reads validate the retained association without rerunning the power curve. Selection and trustworthy summary-only reconstruction retain the validated proof, including its exact support. Native recording metadata independently binds any ratio-relevant generated curve, its exact short-anchor energies and located timer boundaries in one compact fingerprint, together with the qualifying witness fingerprint when present. The original timer events remain the source of the active timeline. A summary with no witness cannot attach a detached proof. Historical curves without the generated association retain conservative numeric ratio filtering. Relevant recording changes and located timer edits invalidate calculation evidence and affected generated summaries. A timer-only recalculation refreshes activity, lap and event results while preserving independently supplied device statistics. Partial crops and shifted transfers recalculate dependent evidence. The witness is separate from calculated stream measurements and deprecated 3D strain evidence.

The original structural `StreamInterface` remains compatible with legacy custom implementations. Use
`NativeStreamInterface` for the additional native API. Stream operations work across the package’s separate ESM and CommonJS entry points.
`Stream.fromSamples()` and its recording clones return the concrete `NativeStream` type, including the read-only `getData(options)` overload and `getSampledData(options)`. The extensible `Stream` class keeps the historical boolean `getData(onlyNumeric, filterInfinity)` declaration so existing subclasses can override it. Use `getSampledData(options)` on a legacy constructor, IBI stream or subclass for the same read-only native sampling. This avoids passing a sampling object through a boolean-only override. Filtered compatibility reads, including activity ranges, time/duration and interval-weighted summaries, honor a subclass's `getData()` override. A subclass with a custom display must implement `clone()` to construct an independent same-type instance with the same recording, revision and display behavior before it can be attached to a second activity. This same-type clone requirement also applies to raw IBI subclasses. Internal derivation of a differently named recording, including altitude smoothing and swimming cadence normalization, uses the base recording clone independently of custom same-type `clone()` implementations. Constructor and replacement inputs are copied into an independent array while retaining sparse slots. Explicit IBI end times must be finite at every supplied position; holes are rejected.
An activity takes ownership of a stream on its first attachment. Attaching that stream to another activity creates an independent recording with the same samples and revision, without inheriting the first activity’s filter or prepared fill. The originally supplied reference resolves to the activity’s local recording for reads and removal. Removed references cease to resolve until reattached. A detached temporary stream that has never been attached remains an explicit read target. `getAllStreams()` returns a detached membership array; use the activity’s attachment and removal methods to change membership.
Activity fill and shaping use isolated compatibility views. `getUnfilteredData()` exposes the original eligible
one-second projection. Activity fill never overwrites the original observation timestamps or provenance.
Structural native implementations retain their own display unless they opt into the optional compatibility fill or transform methods. For opt-in, also implement the corresponding unfiltered compatibility getters, preserve original observations, revision and filter state, and avoid carrying activity-specific fill in clones. Without a display transform capability, shaping leaves the structural provider's display intact. Built-in legacy shaping retains recording identity and never promotes previously filled values to original observations. Legacy structural cloning and shaping preserve available unfiltered interval evidence from JSON or `getIntervalSupport()` when JSON omits it. Filtered reads cannot reuse the weights, and a provider that withholds evidence during filtering can only retain weights it exposes separately. Compatibility power summaries and scoring use intentionally shaped unfiltered legacy values at recorded positions, consistent with legacy JSON. For native streams they continue to use original eligible observations.
For revisionless structural legacy streams, unchanged preparation skips recording writes. When preparation fills slots, it retains an independent original grid together with validated interval evidence and witnesses the unfiltered prepared contents across package formats. The original weights continue to support unfiltered summaries and recording clones, while generated fill slots supply no interval weight. A changed provider grid invalidates the fill witness. An independently witnessed post-write interval correction updates the original weights while preserving original occupancy. Explicit edits through `Activity.addDataToStream()` invalidate the witness even if the replacement value is unchanged. A direct third-party replacement with identical data and observable interval evidence is indistinguishable from unchanged data without a recording revision. A filter may temporarily hide getter evidence. If it is unavailable after a preparation write, the first observable state establishes the new comparison basis while retaining known original weights. Subsequent observable edits update those weights.
Filters apply to detached display arrays. Legacy serialization retains the unfiltered prepared display, including
historic fill. Explicit recording replacement/grid edits clear prepared display transforms. `releaseCachedViews()`
releases projection and custom caches while retaining explicitly prepared compatibility displays.

Explicit invalid native observations remain in `getSamples()` but do not supply eligible compatibility values or
Time occupancy. Valid zero remains eligible. Regeneration computes sensor filling from recorded occupancy. Original imported record timestamps used for historical sensor fill are retained through importer-owned stream selection and unchanged regenerations, including when switching between the CommonJS and ESM package entry points. Recording-revision and membership witnesses track this evidence. Relevant stream or timing edits invalidate it. Legacy public `Time` uses the historical prepared display values and active read filters; native `Time` uses original eligible observations. Absent native display slots are `null`, including outside a short recording. Legacy undefined compatibility slots retain their historical behavior. Custom fill uses actual aggregate contributors, treats pauses as
half-open and resets at invalid or structural breaks.

Recorded HR from length-based pool imports remains independently sparse during full or selective activity regeneration, including when the activity is imported and regenerated through opposite module formats.

## FIT observations

FIT Record timestamps retain their whole-second precision, including ordered, independently addressable observations
at the same instant. Complementary records supply only their own fields. A later supplied invalid observation removes
that field's eligible value from the compatibility slot. Omitted fields leave the preceding observation intact. Source
field names are exposed through stream timing and sample evidence, and explicit `device_index`, power counters and GPS
accuracy are retained when available. Independent counter and coordinate accuracy records retain their own elapsed positions
in stream timing evidence. When the primary power or coordinate measurement is absent, `ActivityUtilities.getImportedSourceEvidence` retains the corresponding source evidence for both full and selective reads. Decoded coordinate precision is preserved in native samples while the compatibility
projection retains its existing rounding. `sourceTime128` holds the original FIT ticks (0–254) for interpretation separately
from the timestamp. FIT import does not assign fractional observation times from these ticks. Original pause evidence
uses elapsed milliseconds, including stop/resume boundaries. Native samples remain independent of historical display fill.

A bounded FIT definition pass distinguishes explicitly supplied invalid fields from unsupplied fields without retaining
raw message payloads. A recoverable malformed tail retains evidence through the last reconciled complete record. Static invalid-only fields preserve historical stream availability. `ActivityUtilities.getImportedSourceEvidence(activity, type)` returns frozen original observations and timing for retained source evidence that does not supply an independent usable stream, including suppressed aliases. The recording remains separate from activity streams and is readable through either public ESM or CommonJS entry point on the same activity. Compatible scalar native and developer fields with the same name within one Record retain independent source identities and wire order. Detached invalid-only aliases likewise retain original Record and field order.
Unsupported nonscalar developer fields cannot erase an independent scalar observation. Standalone fractional cadence
retains its own elapsed position and explicit sensor identity. Uniquely associated same-time cadence values from compatible sensor identities retain the fractional component.
Compressed accumulated-power counters remain accessible through `getImportedSourceEvidence(activity, DataAccumulatedPower.type)` even without an ordinary power or accumulated-power stream. Rollover and counter expansion remain unresolved. Pool length-derived metrics use calculated interval observations and an independent legacy
projection. When a recorded sensor and a calculated length value share a metric, native observations identify both sources
and the established compatibility precedence is retained. Pool occupancy for filling remains independent of selective output
and of independent HR and power timestamps. Native JSON preserves the retained observations and timing evidence.
Original source files are required to recover observations from
older projected JSON.

## GPX observations

GPX activity imports retain fractional point timestamps and the source order of duplicates. Activity start/end dates
remain JavaScript dates at millisecond resolution. Native elapsed times retain available fractional milliseconds relative
to the activity start, and mixed source timestamp precision is recorded per observation. Trackpoint latitude and longitude
are handled as an atomic pair with genuine zero and stationary positions. Supplied malformed or out-of-range pairs and
an explicit `none` fix remain identifiable as invalid evidence. Horizontal and vertical accuracy, HDOP, VDOP, PDOP,
satellite count and the supplied fix quality are retained when available. Named accuracy extensions support metres with
an omitted unit or an explicit `m` unit. Dilution of precision remains distinct from accuracy in metres.

Each original recording preserves its source extension path. Valid zero power, cadence and speed observations remain
available, while an explicit invalid scalar creates an invalid observation and an omitted field supplies no observation.
A recorded HR zero remains a visible compatibility dropout marker and invalid for native HR coverage. Eligible direct,
Garmin and ClueTrust extensions retain their documented precedence. Eligible alternate qualified extension fields remain accessible in detached source evidence in XML field order. Multiple recognized Garmin extension blocks can supply independent observations. Original segment identities are available with each observation; `getNativeTimingEvidence().recordingSegments` records the source-ordered segment extents when more than one segment is available. These structural boundaries are independent of half-open timer pause ranges. Custom sampling respects segment ownership, including sparse readings at shared endpoints. Legacy display
filling remains a compatibility view. Native geographic movement and distance-derived rates use original paired coordinate steps
and the recording clock. Invalid-only and quality-only source evidence is accessible through
`ActivityUtilities.getImportedSourceEvidence(activity, type)` without creating a usable stream. Original GPX files are
required to recover this information from saved compatibility JSON. GPX route parsing and export retain their existing
contracts.

## TCX observations

TCX activity imports retain source timestamps, including available fractional milliseconds, and original ordered duplicate fields. Activity and lap dates retain their millisecond compatibility contract. A supplied cumulative distance is recorded in metres. Latitude and longitude are an atomic position pair, including stationary zero coordinates, with supplied malformed or incomplete pairs retained as invalid evidence. For directly owned Position quality fields the importer retains numeric `HorizontalAccuracy` and `VerticalAccuracy` (metres), `HDOP`, `VDOP`, `PDOP`, `Satellites` and scalar `Fix` when available. It does not infer a fix or accuracy from the coordinates.

Each timed observation retains its zero-based `sourceTrackId` within the activity and `sourceLapId`. For activity recordings with multiple Tracks inside a lap, `segmentId` and `getNativeTimingEvidence().recordingSegments` identify structural continuity groups and bounds. Continuity groups follow chronological Track bounds independently of XML Track order. An ordinary lap boundary alone continues the preceding lap’s Track with the latest chronological endpoint, including when a shorter Track is nested within it. If multiple Tracks share that endpoint, each metric continues from the Track owning its last explicitly supplied field at the shared time. A metric without a supplied endpoint does not acquire an inferred continuation. Native custom sampling respects the original Track breaks. Compatibility sensor filling is local to the same group, and existing distance-derived speed intervals do not bridge Track breaks or explicit invalid distance observations even when a later valid endpoint shares a projected grid slot. Exact duplicate timestamps retain their last explicitly supplied field owner. Native distance and geographic movement use the supported original counter or geographic path and respect timer and recording boundaries.

Direct valid cadence retains precedence over the wrapped RunCadence alternative. Recorded TPX speed retains precedence over eligible exporter-specific speed layouts, including the recognized COROS km/h conversion. Native source observations preserve genuine zero power, cadence and speed, explicit invalid readings and field omission separately. Eligible blank cadence remains missing evidence and does not erase another supplied reading. At a shared terminal endpoint, a blank field retains its Track and lap identities without claiming a competing metric continuity group when another Track supplies the endpoint. Timed observations outside the activity Date bounds remain available through native reads. Compatibility Time, display and legacy calculation support are restricted to the activity bounds, including the fractional remainder of the final recorded Date millisecond. Eligible suppressed alternatives and invalid-only fields are readable through `ActivityUtilities.getImportedSourceEvidence(activity, type)`. The activity's existing cadence-to-stroke-rate semantics apply to native recordings and detached evidence. Saved projected activity JSON remains readable. Reparse original TCX to recover native evidence and refresh dependent summaries.

## Suunto DeviceLog observations

Suunto temperature summaries use finite positive Kelvin fields independently. A zero-Kelvin placeholder or an absent field is unavailable; a supplied 273.15 K remains an authoritative zero Celsius result. Eligible native temperatures can provide missing summaries while invalid raw Kelvin readings remain accessible as original source evidence.

Suunto JSON retains each timed sensor observation with the available fractional timestamp, zero-based
`sourceRecordId` in the DeviceLog and `sourceSnapshotId` identifying the first occurrence of an equal complete
non-clock payload. These IDs are independent of stream selection. Equality alone does not classify an observation
as stale. When `UTC` is supplied separately, `sourceClockTimeMs` retains its activity-relative timestamp without
assuming that it describes every sensor’s acquisition clock.

The primary latitude and longitude pair is converted from radians to degrees atomically. Stationary zero coordinates
are valid. Independently supplied `GPSLatitude` and `GPSLongitude` fields retain their original numerical values via
`ActivityUtilities.getImportedSourceEvidence(activity, 'suunto:GPSLatitude')` and the corresponding longitude key.
Those source fields do not establish another canonical coordinate stream or a unit interpretation. Supplied positioning
quality remains attached to its timed evidence, including quality-only observations. Invalid-only and quality-only
recordings remain accessible via `ActivityUtilities.getImportedSourceEvidence(activity, type)`. The later leg owns
an ordinary point at a shared activity boundary. The closing leg retains the historical terminal compatibility display
cell, including when that is the only displayed cell for a selected metric. It is absent from the closing leg’s
original observations, recorded grid, native custom sampling, Time occupancy and measurement calculation reads. Public squashed, ranged and positional compatibility reads expose the same display cell; measurement helpers retain the owned samples even when a display filter is in use. A display-only stream cannot supply a derived-stream dependency. If the owned source recording produces a derived stream of that type, its original calculated support is retained and the adjacent point is display-only. Standalone clones retain the display cell; an independent activity attachment drops it. A recording containing only a display cell remains dependency-ineligible after attachment and until genuine data replaces it, including during unit generation.
Legacy projected JSON can retain the displayed value but cannot reconstruct this source ownership distinction;
native JSON preserves the display-only ownership and independent measurement support. Explicit, unambiguous pause events are retained
as activity-relative ranges.

The existing qualifying IBI-derived HR override continues to use the established causal filter and more than ten plausible
beat observations. Fractional source anchors and exact leg endpoints determine which beat intervals qualify. Its native HR samples have `origin: 'ibi-derived'` and their beat-ending times. Original recorded HR
remains separately accessible through `ActivityUtilities.getImportedSourceEvidence(activity, DataHeartRate.type)` when
that override applies. Otherwise the native HR stream uses the direct sensor readings. Raw IBI is independent of the HR
stream and compatibility chart. Invalid supplied beats retain their original position in an imported raw IBI stream; a timestamp-only invalid beat at a shared boundary belongs to the later leg, while a positive interval crossing that boundary remains eligible for clipped overlap in both legs. Raw IBI native sampling retains explicit pause discontinuities, including on clones. RR analysis and HR qualification use the same precise `activityBounds` evidence. Distinct fractional pause and resume times remain distinct during timer validation and event creation. Incoming legs inherit an active pause from the same chronologically ordered source events.
Legacy cumulative IBI arrays continue to work. Full and selective imports retain each requested sensor's original
observations and compatibility fill clock. Reparse original DeviceLog JSON to recover this evidence from older projected
activity JSON. Versioned activity JSON preserves the acquired native observations and source clock. The synchronous `SuuntoSampleMapper`
export retains the established field mapping and conversion contract. Suunto JSON loads its reader, native collection and summary mapping together on demand.

## Suunto SML observations

The XML adapter retains the supplied UTC timestamp text or combines a supplied elapsed `Time` with its first valid
UTC anchor (or a valid header timestamp when UTC is absent). The XML numeric clock's decimal precision is retained,
independently of the anchor precision. XML `Pause.State` values `True` and `False` are normalized only within the
supported SML pause field. Other malformed state representations and exact conflicting timestamps retain the existing
invalid timing protections. Repeated state representations are idempotent. Contradictory simultaneous states leave
the timer state unknown until the next unambiguous observation. Confirmed intervals before and after the conflict
retain their pause ranges and compatibility events. An affected window cannot infer its active duration from the
unknown interval; a conflict after its endpoint cannot invalidate its established timing. Malformed states leave
inferred timing unresolved; independently valid compatibility timer events and validated summary timing retain
their established behavior. Timed states before the first actual activity and timed malformed states after the
owned interval cannot invalidate that interval; legitimate inter-leg inheritance is retained. XML continues to use its existing header
sport authority, and its synthetic activity marker has no sensor observations.

The SML JSON envelope accepts independently encoded string and object `Attributes`. An envelope row can contain a
sensor sample, an RR batch, both or neither. Recoverable malformed attributes do not discard adjacent valid samples
or subsequent batches. Original source row ordinals, including positions separated by RR-only rows, remain accessible
on native sensor observations. A separately supplied UTC clock remains independent. Missing inner clock values can
use a valid envelope clock. Without an explicit final stop the latest valid sample supplies the endpoint, independent
of source row order. Timed beat batches retain their fractional source anchor. Independent non-overlapping anchored
batches are processed chronologically and carry their untimed continuations. Independence uses exact source-decimal
anchor and interval arithmetic, with no overlap tolerance. Repeated or overlapping anchors retain
the existing cumulative interpretation. An absent or empty RR container does not establish a raw IBI stream.
Direct/derived HR selection and
raw IBI eligibility continue to use the shared DeviceLog path. Full and selective reads retain the same requested
observations, pause ranges and beat-ending times. Reparse original SML files for these observations; the legacy activity
JSON projection cannot recover discarded timing evidence.

## Checkpoint comparisons

Build the selected revision and capture the fixture corpus and performance measurements with an explicit external evidence path.
Run the same command with the same Node runtime and repetition count for the candidate. Keep recording-level captures private.

```sh
npm run build
node --expose-gc scripts/native-stream-checkpoint.mjs capture /tmp/reference-private.json 11
node --expose-gc scripts/native-stream-checkpoint.mjs compare /tmp/reference-private.json /tmp/candidate-private.json /tmp/comparison.md
node --expose-gc scripts/native-stream-checkpoint.mjs paired /tmp/paired.json /tmp/reference-checkout REFERENCE_REVISION
```

The comparison reports aggregate values, method and eligibility differences, performance distributions and measured budgets.
It accepts an optional final Markdown assessment argument for the milestone's decision compliance and human-review guidance.
Set `SPORTSLIB_CAPTURE_ROOT` and `SPORTSLIB_CAPTURE_REVISION` together to compare against an archived, built reference.
The optional third capture argument is an authorized external corpus directory. No recording-level data belongs in source control. The `paired` command runs a fixed alternating sequence in fresh Node processes and reports all measured rounds without corpus warmup.
