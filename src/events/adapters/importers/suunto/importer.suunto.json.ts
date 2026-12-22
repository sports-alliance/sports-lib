import { setRecordingTimeline } from '../../../../activities/activity-recording-timeline';
import { retainTimerTime } from '../../../../activities/timer-event-clock';
import { registerSuuntoHeartRateRefresh } from '../../../../activities/activity-editing';
import { Event } from '../../../event';
import { Activity } from '../../../../activities/activity';
import { removeExcludedTerrainSummaryMetricsForStats } from '../../../../activities/activity.metric-semantics';
import { Creator } from '../../../../creators/creator';
import { Lap } from '../../../../laps/lap';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataCadence } from '../../../../data/data.cadence';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { EventInterface } from '../../../event.interface';
import { ImporterSuuntoActivityIds } from './importer.suunto.activity.ids';
import { ImporterSuuntoDeviceNames } from './importer.suunto.device.names';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { LapInterface } from '../../../../laps/lap.interface';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataVO2Max } from '../../../../data/data.vo2-max';
import { DataPause } from '../../../../data/data.pause';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataFusedLocation } from '../../../../data/data.fused-location';
import { ActivityTypes } from '../../../../activities/activity.types';
import { LapTypes } from '../../../../laps/lap.types';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { DataFusedAltitude } from '../../../../data/data.fused-altitude';
import { EventUtilities } from '../../../utilities/event.utilities';
import { DynamicDataLoader } from '../../../../data/data.store';
import { DataIBI } from '../../../../data/data.ibi';
import { IBIStream } from '../../../../streams/ibi-stream';
import { addImportedObservations, addImportedRecordedColumns } from '../import-observations';
import { retainImportedSourceEvidence, retainImportedNativeSamples } from '../../../utilities/imported-source-evidence';
import { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { DataSteps } from '../../../../data/data.steps';
import { DataPoolLength } from '../../../../data/data.pool-length';
import { DataDeviceLocation } from '../../../../data/data.device-location';

import { DataStamina } from '../../../../data/data.stamina';

import { FileType } from '../../file-type.enum';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { fileActiveDuration } from '../../../utilities/tss/tss-evaluation';
import type { SuuntoTiming } from './suunto-timing';
import { DurationClassInterface } from '../../../../duration/duration.class.interface';
import { StatsClassInterface } from '../../../../stats/stats.class.interface';
import {
  getStreamSelectionFromOptions,
  isStreamTypeAllowedForImport,
  pruneActivityStreamsBySelection
} from '../../../../streams/stream.selection';
import { DataEstimatedSustainableDistance } from '../../../../data/data.estimated-sustainable-distance';


import { SuuntoSampleMapper as sourceSampleMapper, SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './suunto-source-mappings';

import type { SuuntoSourceRecord } from './suunto-source-values';

export class EventImporterSuuntoJSON {
  /** Import recorded timer events and leg-owned zones. Workout speed limits are
   * shared only across one sport; mixed-sport legs require their own limits.
   * Window active time is distinct from elapsed time. Contradictory timing needs
   * independent source evidence, otherwise active/timer/pause stats are absent.
   * Multisport lap windows match timestamp and sport ownership, including switch
   * remainders. Final summaries retain their manual/automatic counter even when
   * only one counter flushes at Stop. Ambiguous automatic remainders cannot borrow
   * a counter from a concurrent manual summary. Stop alignment requires the last
   * timestamped Activity summary in the final leg and cannot move an explicit lap endpoint.
   * Cross-leg laps stay on their ending activity. All-diving workout summaries
   * exclude terrain metrics after the header merge, preserving source streams. */
  static getFromJSONString(jsonString: string, options?: ActivityParsingOptions): Promise<EventInterface> {
    return SuuntoJSONReader.getFromJSONString(jsonString, options);
  }
}

/** Internal adapter entry retaining original SML source positions and precision. */
export function getSuuntoFromAdapterJSONString(jsonString: string, options: ActivityParsingOptions, sourceRecords: readonly SuuntoSourceRecord[]): Promise<EventInterface> {
  return SuuntoJSONReader.getFromJSONString(jsonString, options, sourceRecords);
}

class SuuntoJSONReader {
  static getFromJSONString(
    jsonString: string,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    sourceRecords?: readonly SuuntoSourceRecord[]
  ): Promise<EventInterface> {
    return import('./suunto-native-records').then(({ readSuuntoRecords, selectSuuntoRecords, readSuuntoTimerWindow, suuntoActivityBounds, readSuuntoRRIntervals, selectSuuntoRR, addSuuntoNativeStreams, getStats, setIntensityZones, getSettings, readSuuntoTimingSource, resolveSuuntoTiming, resolveSuuntoMultisportLaps }) => {
      const eventJSONObject = JSON.parse(jsonString);
      const streamSelection = getStreamSelectionFromOptions(options);
      // debugger;
      // Create a creator and pass it to all activities (later)
      const creator = new Creator(
        ImporterSuuntoDeviceNames[eventJSONObject.DeviceLog.Device.Name] || // Try to get a listed name
          eventJSONObject.DeviceLog.Device.Name // If not fallback to typed
      );
      creator.serialNumber = eventJSONObject.DeviceLog.Device.SerialNumber;
      // The format establishes the provider; a device's display name does not.
      creator.manufacturer = 'Suunto';
      creator.hwInfo = eventJSONObject.DeviceLog.Device.Info.HW;
      creator.swInfo = eventJSONObject.DeviceLog.Device.Info.SW;

      // Go over the samples and get the ones with activity start times
      const activityStartEventSamples = this.getEventSamples(eventJSONObject.DeviceLog.Samples, 'Activity');

      // Check if there is a Fused Altitude event
      const fusedAltitudeEventSamples = this.getEventSamples(eventJSONObject.DeviceLog.Samples, 'Altitude');

      // Get the lap start events
      const allLapEventSamples = this.getEventSamples(eventJSONObject.DeviceLog.Samples, 'Lap');
      const lapEventSamples = allLapEventSamples.filter(
        (sample: any) => sample.Events[0].Lap.Type !== 'Start' && sample.Events[0].Lap.Type !== 'Stop'
      );

      // Get the stop event
      const stopEventSample = allLapEventSamples.find((sample: any) => sample.Events[0].Lap.Type === 'Stop');

      // Add the stop event to the laps since it's also a lap stop event
      if (stopEventSample) {
        lapEventSamples.push(stopEventSample);
      }

      // Get the activity windows
      const activityWindows = eventJSONObject.DeviceLog.Windows
        ? eventJSONObject.DeviceLog.Windows.filter((windowObj: any) => {
            return windowObj.Window.Type === 'Activity';
          }).map((activityWindow: any) => activityWindow.Window)
        : [];
      const activityTypes = activityStartEventSamples.map(
        (sample: any) =>
          ActivityTypes[<keyof typeof ActivityTypes>ImporterSuuntoActivityIds[sample.Events[0].Activity.ActivityType]]
      );
      const singleSport = new Set(activityTypes).size === 1;

      // Get the lap windows
      const lapWindows = eventJSONObject.DeviceLog.Windows
        ? eventJSONObject.DeviceLog.Windows.filter((windowObj: any) => {
            return windowObj.Window.Type === 'Lap' || windowObj.Window.Type === 'Autolap';
          }).map((lapWindow: any) => lapWindow.Window)
        : [];

      const timingSource = readSuuntoTimingSource(eventJSONObject.DeviceLog.Samples);

      // Create the activities
      const activities: ActivityInterface[] = activityStartEventSamples.map(
        (activityStartEventSample: any, index: number): ActivityInterface => {
          // An explicit stop owns the endpoint; otherwise use the latest valid source clock.
          const fallbackEndTime = stopEventSample ? stopEventSample.TimeISO8601 : timingSource.lastSampleTime;

          const activity = new Activity(
            new Date(activityStartEventSample.TimeISO8601),
            activityStartEventSamples.length - 1 === index
              ? new Date(fallbackEndTime)
              : new Date(activityStartEventSamples[index + 1].TimeISO8601),
            activityTypes[index],
            creator,
            options
          );

          // Set the end date to the stop event time if the activity is the last or the only one else set it on the next itery time
          // Create the stats these are a 1:1 ref arrays
          if (activityWindows[index]) {
            getStats(activityWindows[index]).forEach(stat => {
              activity.addStat(stat);
            });
          }

          const bounds = suuntoActivityBounds(+activity.startDate, +activity.endDate, activityStartEventSample.TimeISO8601,
            activityStartEventSamples[index + 1]?.TimeISO8601 ?? fallbackEndTime);

          const timing = resolveSuuntoTiming(
            +activity.startDate,
            +activity.endDate,
            activityWindows[index],
            timingSource,
            activityStartEventSamples.length === 1 ? eventJSONObject.DeviceLog.Header : undefined,
            (activityWindows.length > 0 && activityWindows.length !== activityStartEventSamples.length) ||
              (activityWindows[index]?.ActivityId !== undefined &&
                ActivityTypes[
                  <keyof typeof ActivityTypes>ImporterSuuntoActivityIds[activityWindows[index].ActivityId]
                ] !== activity.type),
            bounds
          );
          this.applyTiming(activity, timing);
          fileActiveDuration.set(activity, timing.active);
          // A global speed threshold cannot calibrate different sports in the same workout.
          setIntensityZones(
            activity,
            eventJSONObject.DeviceLog.Header,
            activityWindows[index],
            activityStartEventSamples.length === 1,
            singleSport
          );

          // Add the fused altitude event
          if (
            fusedAltitudeEventSamples.some((sample: any) => {
              const timestamp = new Date(sample.TimeISO8601).getTime();
              return timestamp >= activity.startDate.getTime() && timestamp <= activity.endDate.getTime();
            })
          ) {
            activity.addStat(new DataFusedAltitude(true));
          }

          return activity;
        }
      );

      // If nothing found
      if (!activities.length) {
        activities.push(
          new Activity(
            new Date(eventJSONObject.DeviceLog.Header.DateTime),
            new Date(
              new Date(eventJSONObject.DeviceLog.Header.DateTime).getTime() +
                eventJSONObject.DeviceLog.Header.Duration * 1000
            ),
            ActivityTypes.unknown,
            creator,
            options
          )
        );
        // With no leg markers, the header owns the single fallback activity.
        const fallback = activities[0];
        const timing = resolveSuuntoTiming(
          +fallback.startDate,
          +fallback.endDate,
          eventJSONObject.DeviceLog.Header,
          timingSource
        );
        this.applyTiming(fallback, timing);
        fileActiveDuration.set(fallback, timing.active);
      }

      if (activities.length > 1) {
        const sources = resolveSuuntoMultisportLaps(
          activities,
          activityStartEventSamples.map(sample => sample.Events[0].Activity.ActivityType),
          lapEventSamples.map(sample => ({
            end: +new Date(sample.TimeISO8601),
            type: LapTypes[<keyof typeof LapTypes>sample.Events[0].Lap.Type]
          })),
          eventJSONObject.DeviceLog.Windows || []
        );
        sources.forEach((source, index) => {
          const lap = new Lap(new Date(source.start), new Date(source.end), index + 1, source.type);

          if (source.window) getStats(source.window).forEach(stat => lap.addStat(stat));

          if (source.recoverTiming) {
            this.applyTiming(lap, resolveSuuntoTiming(source.start, source.end, source.window, timingSource));
          } else {
            // A global summary can supply its own active time. Without one,
            // the inferred marker interval cannot calibrate active duration.
            const span = (source.end - source.start) / 1000;
            const timing =
              source.window?.Duration !== undefined
                ? resolveSuuntoTiming(source.start, source.end, source.window, { ...timingSource, pauses: [] })
                : { elapsed: span, active: null, pause: null };
            this.applyTiming(lap, timing);
          }
          source.owner.addLap(lap);
        });
      } else {
        // set the start dates of all lap types to the start of the first activity
        const lapStartDatesByType = lapEventSamples.reduce(
          (lapStartDatesByTypeObject: any, lapEventSample: any, index: number) => {
            // If its a stop event then set the start date to the previous
            if (lapEventSample.Events[0].Lap.Type === 'Stop' && lapEventSamples.length > 1) {
              lapStartDatesByTypeObject[lapEventSample.Events[0].Lap.Type] = new Date(
                lapEventSamples[index - 1].TimeISO8601
              );
              return lapStartDatesByTypeObject;
            }
            lapStartDatesByTypeObject[lapEventSample.Events[0].Lap.Type] = activities[0].startDate;
            return lapStartDatesByTypeObject;
          },
          {}
        );
        const laps = lapEventSamples.reduce(
          (lapArray: LapInterface[], lapEventSample: any, lapIndex: number): LapInterface[] => {
            // if there is only one lap then skip it's the whole activity
            if (lapEventSamples.length === 1) {
              return lapArray;
            }
            // Set the end date
            const lapEndDate = new Date(lapEventSample.TimeISO8601);
            // Set the start date.
            // Set it for the next run
            const lap = new Lap(
              lapStartDatesByType[lapEventSample.Events[0].Lap.Type],
              lapEndDate,
              lapIndex + 1,
              LapTypes[<keyof typeof LapTypes>lapEventSample.Events[0].Lap.Type]
            );
            lapStartDatesByType[lapEventSample.Events[0].Lap.Type] = lapEndDate;

            if (lapWindows[lapIndex]) {
              getStats(lapWindows[lapIndex]).forEach(stat => {
                lap.addStat(stat);
              });
            }
            this.applyTiming(
              lap,
              resolveSuuntoTiming(
                +lap.startDate,
                +lap.endDate,
                lapWindows[lapIndex],
                timingSource,
                undefined,
                lapWindows.length > 0 && lapWindows.length !== lapEventSamples.length
              )
            );
            lapArray.push(lap);
            return lapArray;
          },
          []
        );

        // Add the laps to the belonging activity. If a lap starts or stops at the activity date delta then it belong to the acitvity
        // @todo move laps to event so we don't have cross border laps to acivities and decouple them
        activities.forEach((activity: ActivityInterface) => {
          laps
            .filter((lap: LapInterface) => {
              // If the lap start belongs to the activity
              if (lap.startDate <= activity.endDate && lap.startDate >= activity.startDate) {
                return true;
              }
              // if the lap end belongs also...
              if (lap.endDate >= activity.startDate && lap.endDate <= activity.endDate) {
                return true;
              }
              return false;
            })
            .forEach((activityLap: LapInterface) => {
              activity.addLap(activityLap);
            });
        });
      }

      const records = readSuuntoRecords(eventJSONObject.DeviceLog.Samples, sourceRecords);
      const wantsIBI = isStreamTypeAllowedForImport('IBI', streamSelection);
      // HR contributes to the historical fill clock of these sensors even when
      // only that sensor is requested. An IBI-only query still skips HR filtering.
      const wantsHeartRateClock = [DataHeartRate.type, DataAltitude.type, DataCadence.type].some(type => isStreamTypeAllowedForImport(type, streamSelection));
      const rrSource = eventJSONObject.DeviceLog['R-R'];
      const clockOrigin = +activities[0].startDate;

      const recorded = rrSource?.Data && (wantsIBI || wantsHeartRateClock) ? readSuuntoRRIntervals(rrSource.Data,
        Array.isArray(rrSource.Batches) ? rrSource.Batches : undefined, eventJSONObject.DeviceLog.Header?.DateTime, clockOrigin) : undefined;

      activities.forEach((activity, index) => {
        const rawStart = activityStartEventSamples[index]?.TimeISO8601 ?? eventJSONObject.DeviceLog.Header?.DateTime;
        const fallbackDuration = !activityStartEventSamples.length ? Number(eventJSONObject.DeviceLog.Header?.Duration) * 1000 : undefined;
        const rawNext = activityStartEventSamples[index + 1]?.TimeISO8601;
        const final = index === activities.length - 1;
        const rawStop = activityStartEventSamples.length && final ? stopEventSample?.TimeISO8601 ?? timingSource.lastSampleTime : undefined;
        const { owned, terminal } = selectSuuntoRecords(records, activity, rawStart, rawNext, rawStop, fallbackDuration);

        activity.addStat(new DataFusedLocation(owned.some(({ sample }) => this.hasFusedLocData(sample)) || terminal.some(({ sample }) => this.hasFusedLocData(sample))));
        const { ibiData, sampleTimes, derived, activityBounds } = selectSuuntoRR(recorded, activity, clockOrigin, rawStart, rawNext ?? rawStop, final, wantsHeartRateClock, fallbackDuration);
        const { events, ranges: pauses } = readSuuntoTimerWindow(timingSource, +activity.startDate, activityBounds, final);

        if (Number.isFinite(activityBounds.start) && Number.isFinite(activityBounds.end) && activityBounds.end >= activityBounds.start &&
          (activityBounds.start !== 0 || activityBounds.end !== +activity.endDate - +activity.startDate))
          setRecordingTimeline(activity, { originFractionMs: 0, ...activityBounds });

        for (const timer of events) {
          const seconds = timer.time / 1000;
          const event = timer.paused ? new DataStopEvent(seconds) : new DataStartEvent(seconds);
          retainTimerTime(event, timer.time === 0 ? activityBounds.start : timer.time, timer.observedBoundary);
          activity.addEvent(event);
        }

        const heartRateBoundary = addSuuntoNativeStreams(activity, owned, terminal, pauses, derived, streamSelection?.importAllowSet, SuuntoSampleMapper, addImportedRecordedColumns,
          addImportedObservations, retainImportedSourceEvidence, captureImportedSensorFillTimes, activityBounds);

        registerSuuntoHeartRateRefresh(activity, !streamSelection || streamSelection.outputAllowSet.has(DataHeartRate.type), heartRateBoundary);

        if (recorded && (wantsIBI || wantsHeartRateClock)) {
          const beats = new IBIStream(ibiData.map(value => Number.isFinite(value) ? value : null), sampleTimes, true,
            { sourceId: 'suunto:RR', discontinuities: pauses, activityBounds });

          if (wantsIBI) activity.addStream(beats);
          else retainImportedNativeSamples(activity, DataIBI.type, beats.getSamples(), beats.getNativeTimingEvidence());
        }
      });

      // Create an event
      // @todo check if start and end date can derive from the json
      const event = new Event('', activities[0].startDate, activities[activities.length - 1].endDate, FileType.SUUNTO);
      activities.forEach(activity => event.addActivity(activity));

      // Get the settings and add it to all activities as it's logical
      if (eventJSONObject.DeviceLog.Header.Settings) {
        getSettings(DynamicDataLoader.getDataInstanceFromDataType.bind(DynamicDataLoader), eventJSONObject.DeviceLog.Header.Settings).forEach(stat => {
          event.getActivities().forEach(activity => activity.addStat(stat));
        });
      }

      if (activities.length === 1) {
        // A sole activity can inherit missing source observations from the workout header.
        // Preserve a more specific window observation, including valid zero.
        getStats(eventJSONObject.DeviceLog.Header)
          .filter(stat => stat instanceof DataStamina || stat instanceof DataEstimatedSustainableDistance)
          .forEach(stat => {
            if (!activities[0].getStat(stat.getType())) activities[0].addStat(stat);
          });

        const stats = getStats(eventJSONObject.DeviceLog.Header).filter(
          stat =>
            stat instanceof DataSteps ||
            stat instanceof DataVO2Max ||
            stat instanceof DataDeviceLocation ||
            stat instanceof DataPoolLength
        );
        stats.forEach(stat => activities[0].addStat(stat));
      }

      // Generate stats
      EventUtilities.generateStatsForAll(event);

      // Populate the event stats from the Header Object
      getStats(eventJSONObject.DeviceLog.Header).forEach(stat => {
        if (![DataDuration.type, DataTimerTime.type, DataElapsedTime.type, DataPause.type].includes(stat.getType())) {
          event.addStat(stat);
        }
      });
      for (const Constructor of [DataElapsedTime, DataTimerTime]) {
        const values = activities.map(activity => activity.getStat(Constructor.type)?.getValue());
        if (values.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
          event.addStat(new Constructor((values as number[]).reduce((sum, value) => sum + value, 0)));
        }
      }

      // Header summaries must obey the same diving exclusions as generated and restored summaries.
      removeExcludedTerrainSummaryMetricsForStats(
        event,
        activities.map(activity => activity.type)
      );

      activities.forEach(activity => pruneActivityStreamsBySelection(activity, streamSelection));

      return event;
    });
  }

  private static applyTiming(target: DurationClassInterface & StatsClassInterface, timing: SuuntoTiming): void {
    for (const type of [DataDuration.type, DataTimerTime.type, DataElapsedTime.type, DataPause.type]) {
      target.removeStat(type);
    }
    if (Number.isFinite(timing.elapsed) && timing.elapsed >= 0) target.addStat(new DataElapsedTime(timing.elapsed));
    if (timing.active !== null) {
      target.setDuration(new DataDuration(timing.active));
      target.setTimer(new DataTimerTime(timing.active));
      target.setPause(new DataPause(timing.pause!));
    }
  }

  private static hasFusedLocData(sample: any): boolean {
    return !!sample.Inertial || !!sample.GpsRef;
  }

  /** Select by event kind; unrelated entries must never hide activity/lap boundaries. */
  private static getEventSamples(samples: any[], kind: 'Activity' | 'Lap' | 'Altitude'): any[] {
    return samples.flatMap(sample => {
      if (!Array.isArray(sample.Events)) return [];
      const events = sample.Events.filter((event: any) => event?.[kind] && typeof event[kind] === 'object');
      if (kind === 'Activity' && events.length > 1) {
        // Preserve one boundary, but never pick a sport arbitrarily when a sample conflicts.
        const types = new Set(events.map((event: any) => event.Activity.ActivityType));
        return [{ ...sample, Events: [types.size === 1 ? events[0] : { Activity: {} }] }];
      }
      return events.map((event: any) => ({ ...sample, Events: [event] }));
    });
  }


}

export { SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './suunto-source-mappings';

export const SuuntoSampleMapper: {
  dataType: string;
  sampleField: string;
  convertSampleValue(value: number): number;
  isSampleValueValid?(value: unknown): boolean;
}[] = sourceSampleMapper;
