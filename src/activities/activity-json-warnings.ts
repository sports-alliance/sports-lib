import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { calculationEvidence, confirmedPaceExclusions } from './activity-calculation-evidence';
import type { ActivityInterface } from './activity.interface';
import type { LegacyJSONWarning } from '../events/event-json-options';
import { generatedStatTypes } from '../stats/generated-stat-ownership';
import { hasNativeRecording, isNativeStream, isRawIBI } from '../streams/stream-views';
import { hasImportedSourceEvidence } from '../events/utilities/imported-source-evidence';
import { hasImportedFillTimes } from '../events/utilities/imported-sensor-fill-times';
import { suuntoHeartRateSelectionToJSON, activityCalculationStateToJSON } from './activity-calculation-state-json';
import { recordingTimeline } from './activity-recording-timeline';
import { preciseTimerTime } from './timer-event-clock';

/** Report losses without wrapping the legacy payload or storing diagnostics as measurements. */
export function reportLegacyActivityLosses(activity: ActivityInterface, warn: (warning: LegacyJSONWarning) => void): void {
  const clock = recordingTimeline(activity);

  if (clock.originFractionMs !== 0 || clock.start !== 0 || clock.end !== +activity.endDate - +activity.startDate ||
    activity.getAllEvents().some(event => preciseTimerTime(event) !== undefined)) warn({ loss: 'timing' });

  for (const stream of activity.getAllStreams()) {
    if (!isNativeStream(stream)) continue;
    const timing = stream.getNativeTimingEvidence(), type = stream.type;
    const native = hasNativeRecording(stream), raw = isRawIBI(stream);
    let precise = false, invalid = false, source = false, intervalLoss = false;
    let previous: number | undefined;
    const support = stream.getIntervalSupport?.();

    stream.forEachSample((_value, time, _id, validity, origin, evidence) => {
      precise ||= !raw && (time % 1000 !== 0 || previous === time);
      invalid ||= validity === 'invalid';
      source ||= origin !== 'unknown' || !!evidence;
      intervalLoss ||= !!evidence?.interval?.support || !!evidence?.interval && !raw && !support;
      previous = time;
    });

    if (precise || timing?.acquisitionClock || timing?.recordingSegments?.length || timing?.discontinuities?.length || timing?.inheritedTimerStopsMs?.length || timing?.timestampPrecisionMs !== undefined)
      warn({ loss: 'timing', streamType: type });

    if (native) warn({ loss: 'sample-identity', streamType: type });

    if (source || timing) warn({ loss: 'source-evidence', streamType: type });

    if (invalid) warn({ loss: 'invalid-observations', streamType: type });

    if (intervalLoss) warn({ loss: 'interval-support', streamType: type });
  }

  if (activity.getAllEvents().some(event => event.getType() === DataRiderPositionChangeEvent.type)) warn({ loss: 'source-evidence' });

  if (hasImportedSourceEvidence(activity) || hasImportedFillTimes(activity) || suuntoHeartRateSelectionToJSON(activity)) warn({ loss: 'source-evidence' });
  const calculation = activityCalculationStateToJSON(activity);

  if (confirmedPaceExclusions(activity).length) warn({ loss: 'confirmed-exclusions' });

  if (calculationEvidence(activity) || generatedStatTypes(activity).length || calculation?.generatedStreams.length || calculation?.stale || activity.getLaps().some(lap => generatedStatTypes(lap).length)) warn({ loss: 'calculation-evidence' });
}
