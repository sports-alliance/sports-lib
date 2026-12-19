import { DataPower } from '../../../../data/data.power';
import { EmptyEventLibError } from '../../../../errors/empty-event-sports-libs.error';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import { Event } from '../../../event';
import { Activity } from '../../../../activities/activity';
import { Creator } from '../../../../creators/creator';
import { Lap } from '../../../../laps/lap';
import { EventInterface } from '../../../event.interface';
import { CreatorInterface } from '../../../../creators/creator.interface';
import { LapInterface } from '../../../../laps/lap.interface';
import { DataEnergy } from '../../../../data/data.energy';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataDistance } from '../../../../data/data.distance';
import { DataPause } from '../../../../data/data.pause';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { DataHeartRateAvg } from '../../../../data/data.heart-rate-avg';
import { DataHeartRateMax } from '../../../../data/data.heart-rate-max';
import { ActivityTypes, ActivityTypesHelper, ActivityTypesMoving } from '../../../../activities/activity.types';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { LapTypes } from '../../../../laps/lap.types';
import { ImporterSuuntoDeviceNames } from '../suunto/importer.suunto.device.names';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { getTCXSampleMapper } from './importer.tcx.mapper';
import { findTCXDirectCadence, findTCXSpeed, getTCXActivitySource, hasCorosDirectSpeed } from './tcx.compatibility';
import { EventUtilities } from '../../../utilities/event.utilities';
import { convertSpeedToPace, convertSpeedToSwimPace, isNumber } from '../../../utilities/helpers';
import { DataMovingTime } from '../../../../data/data.moving-time';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { findLapExtensionValue, findTrackPointExtensionValue } from './utils.tcx';
import { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { DataTotalCycles } from '../../../../data/data-total-cycles';
import { DataPaceAvg } from '../../../../data/data.pace-avg';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataPowerMax } from '../../../../data/data.power-max';
import { DataCadenceAvg } from '../../../../data/data.cadence-avg';
import { DataActiveLap } from '../../../../data/data-active-lap';
import { DataInterface } from '../../../../data/data.interface';
import { DataSWOLF25m } from '../../../../data/data.swolf-25m';
import { DataSWOLF50m } from '../../../../data/data.swolf-50m';
import { FileType } from '../../file-type.enum';
import { DataCadence } from '../../../../data/data.cadence';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import {
  getStreamSelectionFromOptions,
  isStreamTypeAllowedForImport,
  pruneActivityStreamsBySelection
} from '../../../../streams/stream.selection';

export class EventImporterTCX {
  /**
   * Returns active or rest state of a lap. This is pretty use-full on swim pool activities which are decomposed of many active or rest laps
   */
  static isActiveLap(lapElement: HTMLElement): boolean {
    const lapHasDistance = lapElement.getElementsByTagName('DistanceMeters').length > 0;
    const lapHasMaxSpeed = lapElement.getElementsByTagName('MaximumSpeed').length > 0;
    let lapDistance = 0;
    let lapMaxSpeed = 0;

    if (lapHasDistance) {
      lapDistance = Number(<string>lapElement.getElementsByTagName('DistanceMeters')[0].textContent);
    }

    if (lapHasMaxSpeed) {
      lapMaxSpeed = Number(<string>lapElement.getElementsByTagName('MaximumSpeed')[0].textContent);
    }
    return lapDistance > 0 || lapMaxSpeed > 0;
  }

  /** Import TCX using whole-lap track bounds for elapsed time and the recorded
   * timer for active duration, retaining a valid explicit lap start. Resolve known sport aliases
   * to their canonical type and preserve unrecognized or absent sports as Unknown Sport.
   * By default, infer indoor sports from missing positions per activity before filtering streams.
   * Set `tcx.inferIndoorWithoutPosition` to false to keep the resolved sport.
   * Recover finite, nonnegative speed from a single directly owned ActivityExtension/v2 TPX when
   * Extensions is absent, retaining wrapped precedence and canonical Speed/Pace metrics.
   * Compatibility scalars reject competing namespace lookalikes and non-namespace attributes.
   * Recognized COROS direct Extensions/Speed is converted from km/h to m/s.
   * Position/AltitudeMeters can supply missing standard altitude in metres.
   * Use a trackpoint's finite, nonnegative Cadence (including zero) or its own
   * wrapped Extensions/TPX/RunCadence without scaling. Unwrapped TPX and vendor
   * TPX/Cadence do not supply cadence.
   * Recorded lap cadence must be directly owned by the lap, never a trackpoint.
   * A source lap belongs directly to its activity in the same TCX namespace and needs no track.
   * With activities present, reject with `EVENT_EMPTY_ERROR` if all lack source laps or
   * `PARSING_LIB_ERROR` if only some do. Neither case returns a partial event. */
  static getFromXML(
    xml: Document,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    name = 'New Event'
  ): Promise<EventInterface> {
    return new Promise(resolve => {
      const streamSelection = getStreamSelectionFromOptions(options);
      const sources = Array.from(
        xml.getElementsByTagName('TrainingCenterDatabase')[0].getElementsByTagName('Activity'),
        getTCXActivitySource
      );

      // Check source laps before aggregation can omit zero-duration laps.
      const laplessCount = sources.filter(source => source.lapElements.length === 0).length;
      if (laplessCount > 0) {
        if (laplessCount === sources.length) {
          throw new EmptyEventLibError('No laps found in TCX activities');
        }
        throw new ParsingEventLibError('Incomplete TCX file with missing laps in some activities');
      }

      const activities: ActivityInterface[] = sources.map(({ activityElement, lapElements }) => {
        // Getting activity type
        const resolvedActivityType = ActivityTypesHelper.resolveActivityType(activityElement.getAttribute('Sport'));
        const activityType = resolvedActivityType && Object.values(ActivityTypes).includes(resolvedActivityType)
          ? resolvedActivityType
          : ActivityTypes.unknown;

        // TCX begins with laps, get them
        const corosDirectSpeed = hasCorosDirectSpeed(activityElement);
        const laps = this.getLaps(lapElements, activityType, corosDirectSpeed);

        // Create activity
        const startDate = laps[0].startDate;
        const endDate = laps[laps.length - 1].endDate;

        let activity = new Activity(
          startDate,
          endDate,
          activityType,
          this.getCreator(<any>activityElement.getElementsByTagName('Creator')[0]),
          options
        );

        // Extract activity stats from laps retrieved
        activity = this.extractAndAssignActivityStatsFromLaps(laps, activity);

        // Extract activity stats provided by the root tcx file
        activity = this.extractAndAssignActivityStatsFromTcxRootDef(activityElement, activity);

        // Creates a array of track points elements
        let hasGpsData = false;
        const trackPointElements = lapElements.reduce(
          (trackPointElementArray: Element[], lapElement) => {
            Array.from(lapElement.getElementsByTagName('Trackpoint')).forEach(trackPointElement => {
              trackPointElementArray.push(trackPointElement);
              if (!hasGpsData) {
                hasGpsData = !!trackPointElement.getElementsByTagName('Position')[0];
              }
            });
            return trackPointElementArray;
          },
          []
        );

        if (options.tcx?.inferIndoorWithoutPosition !== false) {
          activity = this.updateActivityTypeCaseIndoor(hasGpsData, activity);
        }

        if (
          !activity.getDistance()?.getValue() &&
          trackPointElements.length &&
          trackPointElements[trackPointElements.length - 1].getElementsByTagName('DistanceMeters')[0]
        ) {
          // If the distance from laps is 0 and there is a last track-point with distance use that
          activity.setDistance(
            new DataDistance(
              Number(
                trackPointElements[trackPointElements.length - 1].getElementsByTagName('DistanceMeters')[0].textContent
              )
            )
          );
        }

        // Setup sample info which could be use when getting sample values
        const hasPowerMeter =
          trackPointElements.findIndex(trackPointElement =>
            Number.isFinite(findTrackPointExtensionValue(trackPointElement.childNodes, 'Watts'))
          ) !== -1;
        const samplesInfo = { hasPowerMeter, corosDirectSpeed };

        // The original mapper created streams before checking sample times.
        // Preserve that order even when no direct reading can be placed on the timeline.
        const hasDirectCadence =
          isStreamTypeAllowedForImport(DataCadence.type, streamSelection) &&
          trackPointElements.some(point => findTCXDirectCadence(point) !== null);

        const mappings = getTCXSampleMapper(hasDirectCadence).filter(mapping =>
          isStreamTypeAllowedForImport(mapping.dataType, streamSelection)
        );
        mappings.forEach(sampleMapping => {
          const subjectTrackPointElements = trackPointElements.filter(element => {
            return (
              (sampleMapping.dataType === DataPower.type && hasPowerMeter) ||
              isNumber(sampleMapping.getSampleValue(element, samplesInfo))
            );
          });
          if (subjectTrackPointElements.length) {
            if (activity.hasStreamData(sampleMapping.dataType)) {
              return;
            }
            activity.addStream(activity.createStream(sampleMapping.dataType));
            subjectTrackPointElements.forEach((subjectTrackPointElement: any) => {
              if (!subjectTrackPointElement.getElementsByTagName('Time')[0]) {
                return;
              }

              const time = new Date(subjectTrackPointElement.getElementsByTagName('Time')[0].textContent);
              const index = activity.getDateIndex(time);
              // Unusable timestamps never contributed an indexed reading to the legacy grid.

              if (!Number.isSafeInteger(index) || index < 0 || index >= 0xffffffff) return;
              activity.addDataToStream(
                sampleMapping.dataType,
                time,
                <number>sampleMapping.getSampleValue(subjectTrackPointElement, samplesInfo)
              );
            });
          }
        });
        if (activity.hasStreamData(DataPower.type) && activity.getStreamData(DataPower.type).some(isNumber)) {
          captureImportedSensorFillTimes(activity, trackPointElements.flatMap(point => {
            const time = point.getElementsByTagName('Time')[0];
            return time ? [new Date(time.textContent || '')] : [];
          }));
        }
        return activity;
      });

      // Init the event
      const event = new Event(name, activities[0].startDate, activities[activities.length - 1].endDate, FileType.TCX);
      activities.forEach(activity => event.addActivity(activity));

      EventUtilities.generateStatsForAll(event);
      event.getActivities().forEach(activity => {
        pruneActivityStreamsBySelection(activity, streamSelection);
      });
      resolve(event);
    });
  }

  private static updateActivityTypeCaseIndoor(hasGpsData: boolean, activity: Activity): Activity {
    if (!hasGpsData) {
      switch (activity.type) {
        case ActivityTypes.Running:
          activity.type = ActivityTypes.IndoorRunning;
          break;
        case ActivityTypes.Cycling:
          activity.type = ActivityTypes.IndoorCycling;
          break;

        case ActivityTypes.Rowing:
          activity.type = ActivityTypes.IndoorRowing;
          break;
      }
    }
    return activity;
  }

  /**
   * Extract activity stats from laps retrieved
   */
  private static extractAndAssignActivityStatsFromLaps(laps: LapInterface[], activity: Activity): Activity {
    // Go over the laps and start filling up the stats and creating the points
    laps.forEach((lap: LapInterface) => {
      const lapDuration = lap.getDuration();
      if (lapDuration?.getValue() === 0) {
        return;
      }

      // Append duration to whole activity
      if (lapDuration && lapDuration.getValue() > 0) {
        const duration = activity.getDuration() ?? new DataDuration(0);
        duration.setValue(duration.getValue() + lapDuration.getValue());
        activity.setDuration(duration);
      }

      // Append timer time to whole activity
      const lapTimer = lap.getTimer();
      if (lapTimer && lapTimer.getValue() > 0) {
        const timer = activity.getTimer() ?? new DataTimerTime(0);
        timer.setValue(timer.getValue() + lapTimer.getValue());
        activity.setTimer(timer);
      }

      // Append elapsed time to whole activity
      const lapElapsed = <DataElapsedTime>lap.getStat(DataElapsedTime.type);
      if (lapElapsed?.getValue() > 0) {
        if (!activity.getStat(DataElapsedTime.type)) {
          activity.addStat(new DataElapsedTime(0));
        }
        (<DataElapsedTime>activity.getStat(DataElapsedTime.type)).setValue(
          (<DataElapsedTime>activity.getStat(DataElapsedTime.type)).getValue() + lapElapsed.getValue()
        );
      }

      // Append moving time to whole activity
      const lapMovingTime = lap.getMovingTime();
      if (lapMovingTime && lapMovingTime.getValue() > 0) {
        const movingTime = activity.getMovingTime() ?? new DataMovingTime(0);
        movingTime.setValue(movingTime.getValue() + lapMovingTime.getValue());
        activity.setMovingTime(movingTime);
      }

      // Append pause time to whole activity
      const lapPause = lap.getPause();
      if (lapPause && lapPause.getValue() > 0) {
        const pause = activity.getPause() ?? new DataPause(0);
        pause.setValue(pause.getValue() + lapPause.getValue());
        activity.setPause(pause);
      }

      // Append distance to whole activity
      if (lap.getDistance()?.getValue() > 0) {
        if (!activity.getDistance()) {
          activity.setDistance(new DataDistance(0));
        }
        activity.getDistance().setValue(activity.getDistance().getValue() + lap.getDistance().getValue());
      }

      // Append energy to whole activity
      if ((<DataEnergy>lap.getStat(DataEnergy.type))?.getValue() > 0) {
        if (!activity.getStat(DataEnergy.type)) {
          activity.addStat(new DataEnergy(0));
        }
        activity.addStat(
          new DataEnergy(
            (<DataEnergy>activity.getStat(DataEnergy.type)).getValue() +
              (<DataEnergy>lap.getStat(DataEnergy.type)).getValue()
          )
        );
      }

      activity.addLap(lap);
    });

    // Looping on laps to assign stats to activity
    if (laps?.length) {
      // Getting avg speed/pace from laps:
      const lapAvgSpeeds = laps
        .filter(lap => (<DataSpeedAvg>lap.getStat(DataSpeedAvg.type))?.getValue() >= 0)
        .map(lap => (<DataSpeedAvg>lap.getStat(DataSpeedAvg.type))?.getValue());

      if (lapAvgSpeeds.length) {
        const avgSpeed = ActivityUtilities.getAverage(lapAvgSpeeds);
        if (avgSpeed > 0) {
          activity.addStat(new DataSpeedAvg(avgSpeed));
          activity.addStat(new DataPaceAvg(convertSpeedToPace(avgSpeed)));
        }
      }

      // Cycles
      const lapTotalsCycles = laps
        .map(lap => (<DataTotalCycles>lap.getStat(DataTotalCycles.type))?.getValue() || 0)
        .filter(count => count > 0);
      if (lapTotalsCycles.length) {
        const lapTotalCycles = ActivityUtilities.getSum(lapTotalsCycles);
        if (lapTotalCycles > 0) {
          activity.addStat(new DataTotalCycles(lapTotalCycles));
        }
      }

      // Avg cadence
      const lapDataCadenceAverages = laps
        .map(lap => (<DataEnergy>lap.getStat(DataCadenceAvg.type))?.getValue() || 0)
        .filter(cad => cad > 0);
      if (lapDataCadenceAverages.length) {
        const dataCadenceAvg = ActivityUtilities.getAverage(lapDataCadenceAverages);
        if (dataCadenceAvg > 0) {
          activity.addStat(new DataCadenceAvg(Math.round(dataCadenceAvg)));
        }
      }
    }

    return activity;
  }

  /**
   * Extract activity stats provided by the root tcx file
   */
  private static extractAndAssignActivityStatsFromTcxRootDef(activityElement: Element, activity: Activity): Activity {
    if (
      !((<DataEnergy>activity.getStat(DataEnergy.type))?.getValue() > 0) &&
      activityElement.getElementsByTagName('Calories')[0]
    ) {
      const calories = Number(activityElement.getElementsByTagName('Calories')[0].textContent);
      if (calories > 0) {
        activity.addStat(new DataEnergy(calories));
      }
    }

    if (
      !((<DataDistance>activity.getStat(DataDistance.type))?.getValue() > 0) &&
      activityElement.getElementsByTagName('DistanceMeters')[0]
    ) {
      activity.addStat(new DataDistance(Number(activityElement.getElementsByTagName('DistanceMeters')[0].textContent)));
    }

    if (activityElement.getElementsByTagName('MaximumSpeed')[0]) {
      activity.addStat(new DataSpeedMax(Number(activityElement.getElementsByTagName('MaximumSpeed')[0].textContent)));
    }

    return activity;
  }

  private static getCreator(creatorElement?: HTMLElement): CreatorInterface {
    const creator: CreatorInterface = new Creator('Unknown Device');
    if (!creatorElement) {
      return creator;
    }
    // Try to see if its a listed Suunto Device name
    if (creatorElement.getElementsByTagName('Name')[0]) {
      creator.name =
        ImporterSuuntoDeviceNames[<string>creatorElement.getElementsByTagName('Name')[0].textContent] ||
        <string>creatorElement.getElementsByTagName('Name')[0].textContent ||
        creator.name;
    }

    if (creatorElement.getElementsByTagName('Version')[0]) {
      creator.swInfo = <string>creatorElement.getElementsByTagName('Version')[0].textContent;
    }
    return creator;
  }

  private static getLaps(lapElements: HTMLElement[], activityType: ActivityTypes, corosDirectSpeed = false): LapInterface[] {
    return lapElements.reduce((lapArray: LapInterface[], lapElement: HTMLElement, lapIndex: number) => {
      // Calculating lap time data (moving time, timer time, elapsed time...)
      const speedThreshold = ActivityTypesMoving.getSpeedThreshold(activityType);
      let movingTime = 0;
      let elapsedTime = 0;
      let timerTime = lapElement.getElementsByTagName('TotalTimeSeconds').length
        ? Number(<string>lapElement.getElementsByTagName('TotalTimeSeconds')[0].textContent)
        : 0;

      const trackPointTime = (point: Element): number => {
        const value = point.getElementsByTagName('Time')[0]?.textContent;
        return value ? new Date(value).getTime() : NaN;
      };
      const trackElements = Array.from(lapElement.getElementsByTagName('Track'));
      let firstTime = Infinity, lastTime = -Infinity;
      for (const track of trackElements) for (const point of Array.from(track.getElementsByTagName('Trackpoint'))) {
        const time = trackPointTime(point);
        if (Number.isFinite(time)) {
          firstTime = Math.min(firstTime, time);
          lastTime = Math.max(lastTime, time);
        }
      }
      // Tracks can be separated by pauses or arrive out of order. Bound the whole
      // lap once, retaining its explicit start even when the first sample is late.
      const rawStart = lapElement.getAttribute('StartTime');
      const lapStart = rawStart ? new Date(rawStart).getTime() : NaN;
      const previousEnd = lapArray.length ? +lapArray[lapArray.length - 1].endDate : NaN;
      // Some exporters leave later lap starts on a timer clock after a pause.
      // Prefer their own recorded start when the stated start overlaps a prior
      // lap but all their points unambiguously follow that lap's end.
      const overlapsPreviousLap = Number.isFinite(firstTime) && lapStart < previousEnd && firstTime >= previousEnd;
      const startDate = new Date(Number.isFinite(lapStart) && !overlapsPreviousLap
        ? lapStart : Number.isFinite(firstTime) ? firstTime : 0);
      if (Number.isFinite(lastTime)) elapsedTime = Math.max(0, (lastTime - +startDate) / 1000);

      // Moving-time intervals remain local to each Track; never bridge a pause.
      const trackSpeeds: number[] = [];
      trackElements.forEach(trackElement => {
        const trackPointsElements = Array.from(trackElement.getElementsByTagName('Trackpoint'));

        // Parsing each track points to determine moving speed
        trackPointsElements.forEach((trackPointElement: Element, index: number) => {
          // Skipping first record to be able to get delta with previous one
          if (index === 0) {
            return;
          }

          const seconds = (trackPointTime(trackPointElement) - trackPointTime(trackPointsElements[index - 1])) / 1000;
          if (!Number.isFinite(seconds) || seconds <= 0) return;

          let speed = findTCXSpeed(trackPointElement, corosDirectSpeed);

          // Try to get m/s using delta distance if speed extension is missing
          if (speed === null) {
            // If distance available on track point, then compute speed with it
            if (
              trackPointElement.getElementsByTagName('DistanceMeters').length &&
              trackPointsElements[index - 1].getElementsByTagName('DistanceMeters').length
            ) {
              const currentDistance = Number(trackPointElement.getElementsByTagName('DistanceMeters')[0].textContent);
              const previousDistance = Number(
                trackPointsElements[index - 1].getElementsByTagName('DistanceMeters')[0].textContent
              );
              const meters = currentDistance - previousDistance;
              speed = meters / seconds;
              trackSpeeds.push(speed);
            }
          } else {
            trackSpeeds.push(speed);
          }

          // We track moving time only if speed available on track points and upper than threshold
          if (speed !== null && speed > speedThreshold) {
            movingTime += seconds;
          }
        });
      });

      // Active or rest lap?
      const isActiveLap = this.isActiveLap(lapElement);

      // If elapsed time not defined or lower than timer time then use timer time as elapsed time
      if (!elapsedTime || timerTime > elapsedTime) {
        elapsedTime = timerTime;
      }

      // If timer time is missing, use elapsed time fallback for active duration.
      if (!timerTime && elapsedTime > 0) {
        timerTime = elapsedTime;
      }

      // If no moving time detected, try to detect from active laps
      if (movingTime === 0) {
        // Lap is considered as active. Track moving time..
        if (isActiveLap) {
          movingTime = timerTime;
        }
      }

      const endDate = new Date(+startDate + elapsedTime * 1000);
      const lap = new Lap(startDate, endDate, lapIndex + 1, LapTypes.AutoLap);

      // Add elapsed, active duration and timer stats to lap
      const roundedElapsedTime = Math.round(elapsedTime * 10) / 10;
      const roundedTimerTime = Math.round(timerTime * 10) / 10;
      lap.addStat(new DataElapsedTime(roundedElapsedTime));
      lap.addStat(new DataDuration(roundedTimerTime));
      lap.addStat(new DataTimerTime(roundedTimerTime));

      // Append moving stat only if moving time has been detected
      // We need that to compute total global moving time later
      if (movingTime > 0) {
        lap.addStat(new DataMovingTime(Math.round(movingTime * 10) / 10));
      }

      // Pause TIME on Object (activity, lap...)
      const pause = elapsedTime > timerTime ? Math.round((elapsedTime - timerTime) * 100) / 100 : 0;
      lap.setPause(new DataPause(pause));

      // Assign is active lap status
      lap.addStat(new DataActiveLap(isActiveLap));

      if (lapElement.getElementsByTagName('TriggerMethod')[0]) {
        lap.type = LapTypes[<keyof typeof LapTypes>lapElement.getElementsByTagName('TriggerMethod')[0].textContent];
      }

      if (lapElement.getElementsByTagName('Calories')[0]) {
        lap.addStat(new DataEnergy(Number(lapElement.getElementsByTagName('Calories')[0].textContent)));
      }

      // Create a stats (required TCX fields)
      lap.addStat(new DataDistance(0));
      if (lapElement.getElementsByTagName('DistanceMeters')[0]) {
        lap.addStat(new DataDistance(Number(lapElement.getElementsByTagName('DistanceMeters')[0].textContent)));
      }

      // Optionals
      if (trackSpeeds.length) {
        const maxSpeed = ActivityUtilities.getMax(trackSpeeds);
        lap.addStat(new DataSpeedMax(maxSpeed));
      } else if (lapElement.getElementsByTagName('MaximumSpeed')[0]) {
        const maxSpeed = Number(lapElement.getElementsByTagName('MaximumSpeed')[0].textContent);
        lap.addStat(new DataSpeedMax(maxSpeed));
      }

      if (lapElement.getElementsByTagName('AverageHeartRateBpm')[0]) {
        const value =
          lapElement.getElementsByTagName('AverageHeartRateBpm')[0]?.getElementsByTagName('Value')[0]?.textContent ||
          lapElement.getElementsByTagName('AverageHeartRateBpm')[0]?.textContent;

        if (value) {
          lap.addStat(new DataHeartRateAvg(Number(value)));
        }
      }

      if (lapElement.getElementsByTagName('MaximumHeartRateBpm')[0]) {
        const value =
          lapElement.getElementsByTagName('MaximumHeartRateBpm')[0]?.getElementsByTagName('Value')[0]?.textContent ||
          lapElement.getElementsByTagName('MaximumHeartRateBpm')[0]?.textContent;

        if (value) {
          lap.addStat(new DataHeartRateMax(Number(value)));
        }
      }

      const lapCadence = findTCXDirectCadence(lapElement);
      if (lapCadence !== null) {
        lap.addStat(new DataCadence(lapCadence));
      }

      // Fetching activity lap speed from records or from extensions if exists according https://www8.garmin.com/xmlschemas/ActivityExtensionv2.xsd schema
      const lapAvgSpeed = trackSpeeds.length
        ? ActivityUtilities.getAverage(trackSpeeds)
        : findLapExtensionValue(lapElement.childNodes, 'AvgSpeed');
      if (lapAvgSpeed !== null) {
        lap.addStat(new DataSpeedAvg(lapAvgSpeed));
        lap.addStat(new DataPaceAvg(convertSpeedToPace(lapAvgSpeed)));
      }

      // Cycles
      const lapTotalCycle = findLapExtensionValue(lapElement.childNodes, 'Steps');
      if (lapTotalCycle !== null) {
        lap.addStat(new DataTotalCycles(lapTotalCycle));
      }

      // Avg Watts
      const lapAvgWatts = findLapExtensionValue(lapElement.childNodes, 'AvgWatts');
      if (lapAvgWatts !== null) {
        lap.addStat(new DataPowerAvg(lapAvgWatts));
      }

      // Max Watts
      const lapMaxWatts = findLapExtensionValue(lapElement.childNodes, 'MaxWatts');
      if (lapMaxWatts !== null) {
        lap.addStat(new DataPowerMax(lapMaxWatts));
      }

      // AvgRunCadence
      const lapAvgRunCadence = findLapExtensionValue(lapElement.childNodes, 'AvgRunCadence');
      if (lapAvgRunCadence !== null) {
        lap.addStat(new DataCadenceAvg(lapAvgRunCadence));
      }

      // Try to set avg cadence from total cycle if not set on swimming activities only
      if (
        isActiveLap &&
        (activityType === ActivityTypes.Swimming || activityType === ActivityTypes.OpenWaterSwimming) &&
        !(lap.getStat(DataCadenceAvg.type) as DataInterface)?.getValue() &&
        timerTime &&
        lapTotalCycle
      ) {
        const lapAvgCadence = Math.round((lapTotalCycle / timerTime) * 60);
        lap.addStat(new DataCadenceAvg(lapAvgCadence));
      }

      // Average SWOLF in 25m and 50m pool
      if (
        isActiveLap &&
        (activityType === ActivityTypes.Swimming || activityType === ActivityTypes.OpenWaterSwimming) &&
        ((lap.getStat(DataCadenceAvg.type) as DataInterface)?.getValue() as number) > 0 &&
        ((lap.getStat(DataSpeedAvg.type) as DataInterface)?.getValue() as number) > 0
      ) {
        const avgCadence = (lap.getStat(DataCadenceAvg.type) as DataInterface).getValue() as number;
        const avgSpeed = (lap.getStat(DataSpeedAvg.type) as DataInterface).getValue() as number;
        const avgPace100m = convertSpeedToSwimPace(avgSpeed);

        const swolf25m = ActivityUtilities.computeSwimSwolf(avgPace100m, avgCadence, 25);
        lap.addStat(new DataSWOLF25m(swolf25m));

        const swolf50m = ActivityUtilities.computeSwimSwolf(avgPace100m, avgCadence, 50);
        lap.addStat(new DataSWOLF50m(swolf50m));
      }

      lapArray.push(lap);

      return lapArray;
    }, []);
  }
}
