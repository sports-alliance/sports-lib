---
title: Maintaining native calculations
summary: Follow recording evidence through calculation, ownership, editing, and event aggregation.
---

Use this guide alongside [native streams](native-streams.md), [metric policies](metrics-and-calculations.md#power-coverage-and-observed-work)
and [native JSON round trips](exporting.md#native-json-round-trips). Power provides a useful example of the path through the implementation.

## Follow a power measurement

1. `src/streams/stream.ts` exposes the original observations through `getSamples()` and `forEachSample()`.
   An observation's typed ID belongs to its stream and recording revision. Its elapsed time, validity, origin,
   and original evidence are independent of its projected display position.
2. `src/events/utilities/native-measurement-timing.ts` establishes support from original observations,
   explicit intervals, timing policy, recording bounds, discontinuities, and active recording segments.
   `powerIntervals()` in `power-intervals.ts` admits finite, nonnegative watts over this support. For example,
   two supported one-second intervals at 200 W and 0 W give an average of 100 W and observed work of 0.2 kJ.
   A genuine recorded zero contributes coverage. Missing or invalid power cannot establish coverage.
3. `ActivityUtilities.generateMissingStreamsAndStatsForActivity()` in `src/events/utilities/activity.utilities.ts`
   generates the applicable statistics. `normalizeIntervals()` in `normalized-intervals.ts` uses eligible,
   contiguous support for its 30-second rolling calculation and retains the fourth-power terms and terminal window evidence.
   `recordPowerMeanEvidence()` and `recordNormalizedPowerEvidence()` in `power-aggregation.ts` retain evidence for generated results.
4. `src/stats/generated-stat-ownership.ts` records which actual statistic objects the calculation produced.
   `currentGeneratedAggregation()` in `src/activities/activity-calculation-evidence.ts` checks that ownership
   and the recording revision before supplying retained measurement evidence. Replacing a generated statistic
   with an independent, equal-valued statistic retires its generated authority. A device-supplied zero remains
   independent. Each metric policy determines when a reported value is eligible and when calculation is needed.
   For example, `resolveNormalizedPower()` applies its own eligibility rule to reported normalized power.

The numeric result, generated ownership and support evidence serve different purposes. Keep the original
identity and revision with evidence so an equal number from another source cannot inherit a calculation's proof.

## Shared recording and timing infrastructure

- `NativeObservations` and `ScalarSampleEvidence` in `src/streams/native-stream.ts` store observation columns
  compactly. The row at index zero establishes shared frozen metadata only if it is calculated, has a positional
  ID (`Object.is(id, index)`), and carries an unclipped interval with no extra provenance. Later rows must meet
  the same conditions and match its direction and duration. Other rows retain independent metadata. An ordinary
  recorded row needing no override triggers sparse storage for the stream. Validity is tracked separately.
- `src/streams/recording-clock.ts` owns exact decimal arithmetic. `exactDecimal()` takes the direct integer
  path for safe integers and `addExact()` avoids rescaling equal scales. `exactRecordingDifference()` takes
  a difference before numeric projection. Reuse these helpers for exact elapsed and interval comparisons,
  including fractional endpoints. Duration-weighted calculations use admitted intervals, with active support
  obtained from `src/activities/active-recording-timeline.ts`.
- `reuseNativeAdjustmentTiming()` in `src/events/utilities/native-terrain-overlap.ts` allows speed and smooth-grade
  timing prepared for generation to be reused in the same summary calculation. The activity, library-owned native
  input stream, expected type, recording revision, timing evidence and exact ordered active-window endpoints must
  match under the same forward policy. Display-only reshaping is compatible. Recording changes or different
  windows require fresh support. Adjusted speed has independent support.
- `Stream.getData()` can return the same frozen default view on repeated reads. `getSampledData()` has its own
  bounded display contract, and callback-filtered reads receive detached data. `recordingChanged()` and
  `releaseCachedViews()` maintain the view lifecycle. The optional `closingDisplayPoints` and `boundaryDisplayGrid` fields
  are initialized together to stabilize the layout for common cached reads. Keep cache invalidation with the stream and avoid writing to its
  private fields. Use original observation reads for measurement evidence.

## Edit, invalidate and recalculate

Call `Activity.editAndRecalculate()` for a batch of synchronous edits, such as changing a power observation by its
ID and changing a timer marker. `atomicActivityEdit()` in `src/activities/activity-editing.ts` coordinates the stages.

1. `runRecordingEdit()` in `src/streams/recording-edits.ts` validates and installs the edit journal. Activity
   snapshots capture the owned streams, statistic and evidence owners, cached views, timer and calculation state,
   and attached parent events. The dependency inputs are captured before invoking the callback.
2. The callback changes the recording or calculation inputs. `activity-edit-dependencies.ts` owns the affected
   stream and statistic rules. `invalidateAfterActivityEdit()` applies them to the accumulated changes and
   timing differences, retiring obsolete evidence while keeping unrelated results.
3. The final recalculation runs once and refreshes the affected parent summaries. Nested edits and asynchronous
   callbacks are rejected. Saving or initiating another calculation during an unfinished edit is unsupported.
4. Any failure, including a failure refreshing a later parent, runs the journal's undo actions in reverse.
   The original owner references, stream contents, statistic ownership and cached views are restored, the journal
   is released, and the original error propagates. A direct stream edit also protects its local state if notifying
   the owner fails. A successful retry starts from the restored state.

After direct edits, `recalculate()` also refreshes pending calculations. Keep dependency decisions separate from
snapshot coverage and transaction control so each can be reviewed independently.

## Save, reopen and aggregate

`activityCalculationStateToJSON()` and `restoreActivityCalculationState()` in `activity-editing.ts` orchestrate
persistence and restoration of calculation state. `activity-rolling-evidence.ts` owns rolling declarations, their
comparison against original support, and read-only evidence access tied to the exact generated statistic.
Keep absent evidence and a known empty set of rolling windows distinct. Full power recordings can omit an
empty marker, whereas detached power and pace retain known empty evidence.
The JSON importer (`src/events/adapters/importers/json/importer.json.ts`) restores generated ownership and
verifies declarations against available original support. Before removing unselected streams,
`retainHistoricalPowerEvidence()` and `retainHistoricalMeanEvidence()` preserve recoverable historical proofs.
Unavailable evidence stays unavailable on repeated saves and reopenings.

`getEventSummaryStats()` in `activity.utilities.ts` uses current eligibility. A pending timer or date change can withhold
an affected generated contribution, while its prior applied clock still matters for validating and preserving
historical evidence. Its request-local `readPending` shares support checks across the clock, measurement and
power families. Their policies for combining contributions remain explicit in `measurement-aggregation.ts`
and `power-aggregation.ts`. Native means use integrals and covered durations. Eligible reported means use
permitted reported weights. Normalized power has rolling eligibility and fourth-power terms. HR has distinct
point eligibility. HR and speed zone durations are summed, while power zones require sport-compatible inputs.

`src/events/utilities/event-observation-overlap.ts` owns retained contributor membership and overlap associations
per event. `captureEventObservationMembers()` in `measurement-aggregation.ts` captures original overlap candidates
before selection. `eventObservationEvidenceToJSON()` shares prepared historical support when building
measurement and power components. `restoreEventObservationEvidence()` verifies associations by saved activity
index. This allows selection and reopening while protecting against duplicate contributions and unresolved
conflicts. Complete membership and date edits before serialization. Custom serializers and callbacks should leave
activity membership and order stable throughout an event save. Changing order mid-save can misalign payload
and proof indices and cause reopening to reject.

## Changing a calculation family

- Establish the family's support, eligibility and numeric policy in its existing calculation utility. For stream
  summaries, start with `STREAM_SUMMARY_FAMILY_POLICIES` in `src/events/utilities/stream-summary-policies.ts`,
  which also feeds edit dependency rules. Keep family-specific eligibility explicit.
- Update affected dependencies in `activity-edit-dependencies.ts`, and use existing generated ownership and
  evidence methods. Extend rolling or event overlap evidence only when the family needs it. Verify selection and
  restoration as well as current results.
- Preserve synchronous public entry points and stable canonical metric keys. The ordered unit conversions in
  `activity.utilities.ts`, shared summary triplets in `src/data/data.store.ts`, and elevation exclusions in
  `src/activities/activity.types.ts` reduce repeated definitions while preserving lookup order and independent
  public maps and arrays. Keep those properties when changing registries or adding a metric.

Focused regression suites include `src/streams/stream-native-json.spec.ts` (identities and evidence),
`src/streams/stream-editing.spec.ts` (views), `src/activities/activity-editing.spec.ts` (ownership, rollback and retry),
`src/activities/activity-rolling-evidence.spec.ts` (rolling persistence), and `src/events/utilities/` suites
`native-power-integration.spec.ts`, `event-summary-power.spec.ts`, `event-summary-observations.spec.ts` and
`event-summary-pending-clock.spec.ts` (numeric results, selection, overlap and clock eligibility).
