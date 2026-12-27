import { independentEventSpeedPaces, eventPaceScope, isHorizontalSpeedSummary, validHorizontalSpeed } from '../../stats/speed-derived-stats';
import { movementSummaryConversion, movementSummaryFields } from '../../activities/activity-movement-families';
import { DynamicDataLoader } from '../../data/data.store';
import { DataEffortPaceAvg } from '../../data/data.effort-pace-avg';
import { DataEffortPaceMin } from '../../data/data.effort-pace-min';
import { DataEffortPaceMax } from '../../data/data.effort-pace-max';
import { DataSpeed } from '../../data/data.speed';
import { cloneActivity } from '../../activities/activity-lifecycle';
import { EventInterface } from '../event.interface';
import { ActivityInterface } from '../../activities/activity.interface';
import { Event } from '../event';
import { trackEventGeneration } from '../../activities/activity-editing';
import { DataActivityTypes } from '../../data/data.activity-types';
import { DataDeviceNames } from '../../data/data.device-names';
import { Privacy } from '../../privacy/privacy.class.interface';
import { DataDescription } from '../../data/data.description';
import type { DataInterface } from '../../data/data.interface';
import { generatedStatTypes, isGeneratedStat, removeGeneratedStat } from '../../stats/generated-stat-ownership';
import { copyStat } from '../../stats/stat-copy';
import { isGeneratedEventPowerCurve, isPowerCurveStat, setGeneratedEventPowerCurve } from '../event-power-curve';
import { ActivityUtilities } from './activity.utilities';
import { DataPowerCurve, DataPowerCurvePoint } from '../../data/data.power-curve';
import { DataDuration } from '../../data/data.duration';
import { DataPower } from '../../data/data.power';
import { DataPowerWattsPerKg } from '../../data/data.power-watts-per-kg';
import { DataRecoveryTime } from '../../data/data.recovery-time';
import { normalizeActivityMetricSemanticsForStats } from '../../activities/activity.metric-semantics';

export class EventUtilities {
  public static mergeEvents(events: EventInterface[]): EventInterface {
    const ordered = events.slice().sort((a, b) => +a.getFirstActivity().startDate - +b.getFirstActivity().startDate);

    const activities: ActivityInterface[] = ordered.flatMap(event => event.getActivities().map(activity => {
      const clone: ActivityInterface = cloneActivity(activity);

      return clone.setID(null);
    }));

    const event = new Event(
      `Merged at ${new Date().toISOString()}`,
      activities[0].startDate,
      new Date(Math.max(...activities.map(activity => +activity.endDate))),
      ordered[0].srcFileType,
      Privacy.Private,
      `A merge of 2 or more activities `,
      true
    );
    event.addActivities(activities);
    this.generateStatsForAll(event);
    return event;
  }

  public static generateStatsForAll(event: EventInterface) {
    // First generate that stats on the activity it self
    event.getActivities().forEach((activity: ActivityInterface) => {
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    });
    this.reGenerateStatsForEvent(event);
  }

  /**
   * Regenerates event-level stats from the current in-memory event state.
   *
   * Important behavior:
   * - Refreshes generated event stats and fills missing fields while preserving independently supplied event stats.
   * - Removes generated fields that no longer have an eligible summary.
   * - Does NOT clear activity stats.
   * - Does NOT read the original imported file (FIT/TCX/GPX/etc.); raw source payload is not retained.
   *
   * Regeneration model:
   * - Single-activity event: owns independent copies of current summary-eligible activity stats.
   * - Multi-activity event: recomputes event summary stats from activity stats, copies a positive recovery estimate
   *   from the chronologically final activity, and aggregates power curves. Timer/elapsed totals are independently
   *   available only when every activity supplies a finite nonnegative value for that clock.
   * - The resulting event summary is canonicalized for its contributing activity types. In particular, an
   *   all-Diving-group event omits terrain ascent/descent, altitude, and grade summaries; mixed events aggregate
   *   those summaries only from their non-diving activities.
   *
   * Interaction with `generateStatsForAll(event)`:
   * - `generateStatsForAll` calls activity generation first (`generateMissingStreamsAndStatsForActivity`),
   *   then calls this method.
   * - Activity generation is "fill missing", not "replace existing": applicable activity stats are preserved.
   * - If activity stats were cleared or removed by caller code before regeneration, missing stats are recomputed
   *   from streams (for example, Average Speed from speed stream mean, Ascent from altitude gain).
   *
   * Distance behavior:
   * - Generated event distance requires a complete finite nonnegative total from the activities.
   * - Missing activity distance requires a distance-producing recording. Reported zeroes retain their authority.
   */
  public static reGenerateStatsForEvent(event: EventInterface) {
    return trackEventGeneration(event, () => this.regenerateEventStats(event));
  }

  private static regenerateEventStats(event: EventInterface) {
    const activities = event.getActivities();
    const single = activities.length === 1;
    const activityTypes = activities.map(activity => activity.type);
    normalizeActivityMetricSemanticsForStats(event, activityTypes);
    event.startDate = event.getFirstActivity().startDate;
    event.endDate = event.isMerge ? new Date(Math.max(...activities.map(activity => +activity.endDate))) : event.getLastActivity().endDate;

    const refreshed = new Set<string>();

    const addSummary = (stat: DataInterface<unknown>, copy = false) => {
      const type = stat.getType(), current = event.getStat<unknown>(type);
      refreshed.add(type);

      if (!current || isGeneratedStat(event, type) && !Object.is(current.getValue(), stat.getValue())) {
        event.addStat(copy ? copyStat(stat) : stat);
      }
    };

    const refreshCurve = !event.powerCurve || isGeneratedEventPowerCurve(event);
    let candidateCurve: DataPowerCurve | undefined;

    addSummary(new DataActivityTypes(activityTypes));
    addSummary(new DataDeviceNames(activities.map(activity => activity.creator.name)));
    ActivityUtilities.getSummaryStatsForActivities(activities).forEach(stat => addSummary(stat, single));
    independentEventSpeedPaces(event, activityTypes, refreshed).forEach(stat => {
      const type = stat.getType();

      if (!single || !activities[0].getStat(type) || isGeneratedStat(activities[0], type)) addSummary(stat);
    });

    // Convert units from the actual authoritative or refreshed summary field.
    for (const type of movementSummaryFields(DataSpeed.type)) {
      const rule = movementSummaryConversion(type);

      if (!rule || single && activities[0].getStat(type) && !isGeneratedStat(activities[0], type)) continue;

      if (eventPaceScope(rule.source) === undefined && (!single || !refreshed.has(type))) continue;
      const source = event.getStat<number>(rule.source);

      if (!source || !refreshed.has(rule.source) && isGeneratedStat(event, rule.source)) continue;
      const value = source.getValue();

      if (isHorizontalSpeedSummary(rule.source) && !validHorizontalSpeed(value)) refreshed.delete(type);
      else addSummary(DynamicDataLoader.getDataInstanceFromDataType(type, rule.convert(value)));
    }

    // Effort pace owns its registered conversions independently of ordinary speed.
    for (const { type: base } of [DataEffortPaceAvg, DataEffortPaceMin, DataEffortPaceMax]) {
      const source = event.getStat<number>(base);

      if (!source || !refreshed.has(base) && isGeneratedStat(event, base)) continue;
      const value = source.getValue();

      if (!Number.isFinite(value) && value !== Infinity) continue;

      for (const [type, convert] of Object.entries(DynamicDataLoader.dataTypeUnitGroups[base])) {
        if (single && activities[0].getStat(type) && !isGeneratedStat(activities[0], type)) continue;
        addSummary(DynamicDataLoader.getDataInstanceFromDataType(type, convert(value)));
      }
    }

    if (single) {
      candidateCurve = activities[0].powerCurve;
      const description = event.getStat<string>(DataDescription.type);

      if (description && description.getValue()) event.description = description.getValue();
    } else {
      // Only the chronologically final leg establishes recovery at the event boundary.
      const recoveryTime = Number(event.getLastActivity().getStat(DataRecoveryTime.type)?.getValue());

      if (Number.isFinite(recoveryTime) && recoveryTime > 0) addSummary(new DataRecoveryTime(recoveryTime));
      candidateCurve = this.aggregatePowerCurves(activities);

      if (candidateCurve) addSummary(candidateCurve);
    }

    for (const type of generatedStatTypes(event)) {
      if (!refreshed.has(type)) removeGeneratedStat(event, type);
    }

    if (refreshCurve) {
      const current = event.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type);
      const shared = !single || candidateCurve === activities[0].getStat<DataPowerCurvePoint[]>(DataPowerCurve.type);
      let curve = candidateCurve;

      if (candidateCurve && shared && isPowerCurveStat(current) && isGeneratedStat(event, DataPowerCurve.type)) curve = current;
      else if (candidateCurve && single) curve = copyStat(candidateCurve);
      setGeneratedEventPowerCurve(event, curve);
    }

    normalizeActivityMetricSemanticsForStats(event, activityTypes);
  }

  private static aggregatePowerCurves(activities: ActivityInterface[]): DataPowerCurve | undefined {
    // Map duration (seconds) -> { maxPower: number, maxWKg: number }
    const mergedCurve = new Map<number, { maxPower: number; maxWKg: number }>();

    activities.forEach(activity => {
      const curveStat = activity.getStat(DataPowerCurve.type);
      if (curveStat && curveStat.getValue()) {
        const points = <DataPowerCurvePoint[]>(<unknown>curveStat.getValue());
        points.forEach(point => {
          const duration = point.duration.getValue();
          const power = point.power.getValue();
          const wKg = point.wattsPerKg ? point.wattsPerKg.getValue() : 0;

          if (!mergedCurve.has(duration)) {
            mergedCurve.set(duration, { maxPower: power, maxWKg: wKg });
          } else {
            const current = mergedCurve.get(duration)!;
            if (power > current.maxPower) {
              current.maxPower = power;
              // Usually max power implies max W/kg, but if weight changed mid-event, we take the W/kg associated with this power or just max W/kg?
              // Let's take max W/kg independently to be safe/best-effort.
            }
            if (wKg > current.maxWKg) {
              current.maxWKg = wKg;
            }
          }
        });
      }
    });

    if (mergedCurve.size > 0) {
      const curvePoints: DataPowerCurvePoint[] = [];
      // Sort by duration
      const sortedDurations = Array.from(mergedCurve.keys()).sort((a, b) => a - b);

      for (const duration of sortedDurations) {
        const data = mergedCurve.get(duration)!;
        const point: DataPowerCurvePoint = {
          duration: new DataDuration(duration),
          power: new DataPower(data.maxPower)
        };
        if (data.maxWKg > 0) {
          point.wattsPerKg = new DataPowerWattsPerKg(data.maxWKg);
        }
        curvePoints.push(point);
      }

      return new DataPowerCurve(curvePoints);
    }
  }
}
