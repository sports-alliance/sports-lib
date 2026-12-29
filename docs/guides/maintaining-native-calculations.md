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

## Calculation owners

These activity modules live under `src/activities/`.

- `activity-calculation-state.ts` owns the shared calculation state. `readActivityState()` and
  `hasPendingRecordingChange()` inspect its current association without creating an owner.
  `ensureActivityState()` establishes one when a write or calculation requires it. `snapshotActivityState()`
  captures the association and its existing mutable owner and sets.
- `activity-calculation-status.ts` separates `hasCalculatedState()` (whether edit protection is needed) from
  `staleCalculationState()` (whether inputs or policy have changed). A dormant owner can still be omitted from
  native JSON. `recordRetainedEvidenceSupport()` reconciles the clock association when evidence is admitted or withdrawn.
- `activity-calculation-timing.ts` compares applied and current clocks using the recording timelines and rolling
  evidence. `timerSupportChange()` distinguishes duration changes, observation endpoints and effective rolling
  stops. Pending activity and lap windows keep their original clock and Date association where known.
- `activity-calculation-scoring.ts` owns score and method attachment, stored and evaluated scoring durations,
  pace policy and calibration, and detached score eligibility. `ActivityUtilities.getTrainingStressScoreEvaluations()`
  can populate a cache and missing power outputs. Diagnostic inspection follows the scoring eligibility rules
  without populating the score cache or publishing a result. The high-level `hasPendingScoringDuration()` decision lives in editing.
- `activity-movement-ownership.ts` decides counter, geographic, adjustment and retained movement sources.
  `native-gnss-distance.ts` owns the bounded GNSS-only invalid-pair estimate. The strict generated counter and its
  original breaks remain independent of inferred GNSS displacements, including on selective restore, crop and
  transfer. The existing detached native recording format carries the strict fallback, with an independent JSON
  association to its generated GNSS owner. Never pass the enhanced counter to ordinary movement.
  `activity-stream-metric-semantics.ts` owns competing stroke-rate recordings and complementary power-balance
  sources, including selection omissions. An unknown stroke source scope (`undefined`) and a known complete scope (`[]`)
  remain distinct, and omission changes prune the corresponding activity and lap evidence.

`activity-editing.ts` and `activity-calculation-state-json.ts` are sibling owners for edit orchestration and
persistence. Each depends directly on the domain owners, with no runtime dependency between the siblings.
Lower calculation rules stay independent of the calculation-state JSON type. `Activity` and the JSON importer
call the appropriate owner directly.

## Edit, invalidate and recalculate

Consider a 90-second activity attached to two events, with native Power and Temperature recordings, a generated
power mean and a timer pause from 10.125 to 12.375 seconds. Change a 200 W observation at one second to zero
by its original ID inside `Activity.editAndRecalculate()`. `atomicActivityEdit()` in `activity-editing.ts` coordinates the stages.

1. `runRecordingEdit()` in `src/streams/recording-edits.ts` validates the synchronous edit and installs the journal.
   `snapshotActivity()` captures statistics and membership, then `snapshotActivityState()` records the weak
   association, existing owner and its live changed and generated-stream sets. Stream contents and cached views,
   laps, timer markers, parent events and other calculation state are captured next. `captureActivityEditInputs()`
   reads the applied timer support and dependency inputs before invoking the callback.
2. `power.updateSample(id, 0)` advances the recording revision and invalidates derived stream views. The owner
   notification adds the affected stream type to the journal. `invalidateAfterActivityEdit()` uses the dependency rules
   in `activity-edit-dependencies.ts` and the recorded timing differences to retire the obsolete generated power
   results and evidence while preserving unrelated authority.
3. The final recalculation runs once, creates any newly supported generated statistics and attaches their evidence.
   `finishActivityCalculation()` settles the applied clock and pending changes before refreshing the affected
   parent summaries. Nested edits and asynchronous callbacks are rejected. Saving or initiating another
   calculation during an unfinished edit is unsupported.
4. If refreshing a second parent throws after the first refresh succeeds, `runRecordingEdit()` unwinds the journal
   in reverse, restoring the captured parent summaries, stream contents and cache references, statistic ownership,
   live state sets and the original applied clock. If the edit created its first state owner, rollback removes that
   association. The journal is cleared in `finally` and the original error propagates. A direct stream edit also
   protects its local state if notifying the owner fails. A successful retry starts from the restored state.

After direct edits, `recalculate()` refreshes pending calculations. Keep dependency decisions separate from
snapshot coverage and transaction control so each can be reviewed independently.

## Save, reopen and aggregate

Continue the example after a successful retry. Move the held timer stop from 10.125 to 10.375 seconds with
`stopMarker.setValue(10.375)`, leaving `recalculate()` pending. The first active window now ends at 10,375 ms. The generated result still belongs to the
previous applied support (`[0, 10125)` and `[12375, 90000)` ms). `pendingAggregationSupport()` compares the
clocks, and the live event summary can withhold the affected generated contributions.

`Activity.toJSON()` writes generated statistic metadata through `nativeStatMetadata()`.
`activityCalculationStateToJSON()` in `activity-calculation-state-json.ts` writes generated-stream ownership and
the pending clock association, including `pendingTimerSupport` and known `pendingRecordingBounds`. The
`activity-rolling-evidence.ts` owner ties retained rolling windows to the exact generated statistic, and its
verification helpers compare declarations with available original support. Keep absent evidence and a known
empty set of rolling windows distinct. Full power recordings can omit an empty marker, whereas detached power
and pace retain known empty evidence.

When reopening this document with a selection that keeps Temperature and omits Power, the JSON importer
(`src/events/adapters/importers/json/importer.json.ts`) restores generated statistic ownership using
`restoreGeneratedStatTypes()`, rebuilds reproducible selected stream conversions where eligible, and calls
`restoreActivityCalculationState()` to admit the
historical declarations with their known clock. Before final stream pruning, `retainHistoricalPowerEvidence()`
and `retainHistoricalMeanEvidence()` preserve recoverable historical proofs from available original support.
The selected activity can retain that former calculated result and support evidence while the moved stop remains
pending. Without the required original support, repeated saves and reopenings cannot promote unavailable evidence
to a measured proof.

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
`src/streams/stream-editing.spec.ts` (views), `src/activities/activity-calculation-state.spec.ts` (state and read
semantics), `src/activities/activity-editing.spec.ts` (ownership, rollback and retry),
`src/activities/activity-rolling-evidence.spec.ts` (rolling persistence), and `src/events/utilities/` suites
`native-power-integration.spec.ts`, `event-summary-power.spec.ts`, `event-summary-observations.spec.ts` and
`event-summary-pending-clock.spec.ts` (numeric results, selection, overlap and clock eligibility).
`event-summary-rates.spec.ts` and `power-side-streams.spec.ts` exercise competing recording-source ownership.
