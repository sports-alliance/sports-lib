import { millisecondsFromSeconds, secondsFromMilliseconds, shiftRecordingTime } from '../../../../streams/recording-clock';
import { recordSummaryOnlySpeedSource } from '../../../../activities/activity-editing';
import { recordingRowBounds, setRecordingTimeline, setRowRecordingBounds } from '../../../../activities/activity-recording-timeline';
import { compareXMLPointTime, parseXMLPointTime, type XMLPointTime } from '../xml-native-records';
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
import { ActivityTypes, ActivityTypesHelper } from '../../../../activities/activity.types';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { LapTypes } from '../../../../laps/lap.types';
import { ImporterSuuntoDeviceNames } from '../suunto/importer.suunto.device.names';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { activityExtensionNamespace, findTCXDirectCadence, getTCXActivitySource, getTCXTrackPoints, getTCXTracks, numericText, uniqueChild } from './tcx.compatibility';
import { EventUtilities } from '../../../utilities/event.utilities';
import { DataMovingTime } from '../../../../data/data.moving-time';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { findLapExtensionValue } from './utils.tcx';
import { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import { addImportedRecordedColumns } from '../import-observations';
import { DataTotalCycles } from '../../../../data/data-total-cycles';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { addGeneratedStat, isGeneratedStat, markGeneratedStat } from '../../../../stats/generated-stat-ownership';
import { DataSpeed } from '../../../../data/data.speed';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataPowerMax } from '../../../../data/data.power-max';
import { DataCadenceAvg } from '../../../../data/data.cadence-avg';
import { DataActiveLap } from '../../../../data/data-active-lap';
import { FileType } from '../../file-type.enum';
import { DataCadence } from '../../../../data/data.cadence';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import {
  getStreamSelectionFromOptions,
  pruneActivityStreamsBySelection
} from '../../../../streams/stream.selection';

function ownedNonnegative(owner: Element, field: string): number | null {
  const value = numericText(uniqueChild(owner, field, [owner.namespaceURI || '']), field === 'DistanceMeters');

  return value !== null && value >= 0 ? value : null;
}

/** A supplied lap/activity LX average is independent of trackpoint speed. */
function ownedAverageSpeed(owner: Element): number | null {
  const namespace = owner.namespaceURI || '';
  const extensions = uniqueChild(owner, 'Extensions', [namespace]);
  const allowed = [activityExtensionNamespace, namespace, ''];
  const lx = extensions && uniqueChild(extensions, 'LX', allowed);
  const value = lx && numericText(uniqueChild(lx, 'AvgSpeed', allowed));

  return value !== null && value >= 0 ? value : null;
}

export class EventImporterTCX {
  /**
   * Returns active or rest state of a lap. This is pretty use-full on swim pool activities which are decomposed of many active or rest laps
   */
  static isActiveLap(lapElement: HTMLElement): boolean {
    return (ownedNonnegative(lapElement, 'DistanceMeters') ?? 0) > 0 || (ownedNonnegative(lapElement, 'MaximumSpeed') ?? 0) > 0;
  }

  /** Import TCX using whole-lap track bounds for elapsed time and the recorded
   * timer for active duration, retaining a valid explicit lap start. Preserve original point
   * observations, Track/lap identities and fractional timestamps before projection. Resolve known sport aliases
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
  static async getFromXML(
    xml: Document,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    name = 'New Event'
  ): Promise<EventInterface> {
    const { addTCXRecordedStreams, readTCXTracks, findTCXSpeed, hasCorosDirectSpeed } = await import('./tcx-native-records');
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
      const laps = this.getLaps(lapElements, activityType);

      // Create activity
      const startDate = laps[0].startDate;
      const endDate = laps[laps.length - 1].endDate;

      let activity = new Activity(
        startDate,
        endDate,
        activityType,
        this.getCreator(activityElement.getElementsByTagName('Creator')[0]),
        options
      );

      // The lap clock includes both the supplied elapsed endpoint and the last
      // actual trackpoint, even when a lap contains no Track.
      const start = recordingRowBounds(activity, laps[0]).start;
      const end = recordingRowBounds(activity, laps[laps.length - 1]).end;

      if (start !== 0 || end !== +endDate - +startDate) setRecordingTimeline(activity, { originFractionMs: 0, start, end });

      // Extract activity stats from laps retrieved
      activity = this.extractAndAssignActivityStatsFromLaps(laps, activity);

      // Extract activity stats provided by the root tcx file
      activity = this.extractAndAssignActivityStatsFromTcxRootDef(activityElement, activity);

      const source = readTCXTracks(lapElements);

      if (options.tcx?.inferIndoorWithoutPosition !== false) {
        activity = this.updateActivityTypeCaseIndoor(source.hasGpsData, activity);
      }

      addTCXRecordedStreams(activity, source, corosDirectSpeed, streamSelection?.importAllowSet, addImportedRecordedColumns,
        retainImportedSourceEvidence, captureImportedSensorFillTimes);
      this.retainSummaryOnlySpeedSource(activity, () => source.hasGpsData || source.points.some(({ element, timing }) => !!timing &&
        (ownedNonnegative(element, 'DistanceMeters') !== null || findTCXSpeed(element, corosDirectSpeed) !== null)));

      return activity;
    });

    // Init the event
    const event = new Event(name, activities[0].startDate, activities[activities.length - 1].endDate, FileType.TCX);
    activities.forEach(activity => event.addActivity(activity));

    EventUtilities.generateStatsForAll(event);
    event.getActivities().forEach(activity => {
      pruneActivityStreamsBySelection(activity, streamSelection);
    });

    return event;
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
        duration.setValue(shiftRecordingTime(duration.getValue(), lapDuration.getValue()));
        activity.setDuration(duration);
      }

      // Append timer time to whole activity
      const lapTimer = lap.getTimer();
      if (lapTimer && lapTimer.getValue() > 0) {
        const timer = activity.getTimer() ?? new DataTimerTime(0);
        timer.setValue(shiftRecordingTime(timer.getValue(), lapTimer.getValue()));
        activity.setTimer(timer);
      }

      // Append exact elapsed duration from each source lap.
      const lapElapsed = lap.getStat<number>(DataElapsedTime.type)?.getValue();

      if (lapElapsed !== undefined && lapElapsed > 0) {
        const previous = activity.getStat<number>(DataElapsedTime.type)?.getValue() ?? 0;
        activity.addStat(new DataElapsedTime(shiftRecordingTime(previous, lapElapsed)));
      }

      // Independently supplied lap movement remains authoritative.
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
        pause.setValue(shiftRecordingTime(pause.getValue(), lapPause.getValue()));
        activity.setPause(pause);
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
      const attachedLaps = activity.getLaps();

      for (const type of [DataElapsedTime.type, DataPause.type, DataTimerTime.type, DataDuration.type]) {
        const stat = activity.getStat(type);
        const contributors = attachedLaps.filter(lap => (lap.getStat<number>(type)?.getValue() ?? 0) > 0);

        if (stat && contributors.length && contributors.every(lap => isGeneratedStat(lap, type))) markGeneratedStat(activity, type, stat);
      }

      const distances = attachedLaps.map(lap => lap.getStat<number>(DataDistance.type)?.getValue());

      if (distances.length && distances.every(distance => distance !== undefined))
        activity.setDistance(new DataDistance(distances.reduce<number>((sum, distance) => sum + distance!, 0)));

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

      if (lapDataCadenceAverages.length && activity.type !== ActivityTypes.Swimming && activity.type !== ActivityTypes.OpenWaterSwimming) {
        const dataCadenceAvg = ActivityUtilities.getAverage(lapDataCadenceAverages);
        if (dataCadenceAvg > 0) {
          activity.addStat(new DataCadenceAvg(Math.round(dataCadenceAvg)));
        }
      }
    }

    return activity;
  }

  /** Only the original source can establish the absence of movement. */
  private static retainSummaryOnlySpeedSource(activity: Activity, hasSourceMovement: () => boolean): void {
    const types = new Set(activity.getAllStreams().map(stream => stream.type));

    if (types.has(DataSpeed.type) || types.has(DataDistance.type) || types.has(DataLatitudeDegrees.type) && types.has(DataLongitudeDegrees.type)) return;

    if (activity.getLaps().some(lap => lap.getStat(DataSpeedAvg.type) || lap.getStat(DataSpeedMax.type)) && !hasSourceMovement()) recordSummaryOnlySpeedSource(activity);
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

    const totalDistance = ownedNonnegative(activityElement, 'DistanceMeters');
    const maximumSpeed = ownedNonnegative(activityElement, 'MaximumSpeed');
    const averageSpeed = ownedAverageSpeed(activityElement);

    if (totalDistance !== null) activity.setDistance(new DataDistance(totalDistance));

    if (maximumSpeed !== null) activity.addStat(new DataSpeedMax(maximumSpeed));

    if (averageSpeed !== null) activity.addStat(new DataSpeedAvg(averageSpeed));

    return activity;
  }

  private static getCreator(creatorElement?: Element): CreatorInterface {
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

  private static getLaps(lapElements: HTMLElement[], activityType: ActivityTypes): LapInterface[] {
    let previousEnd: XMLPointTime | undefined;

    return lapElements.reduce((lapArray: LapInterface[], lapElement: HTMLElement, lapIndex: number) => {
      const sourceTimerTime = ownedNonnegative(lapElement, 'TotalTimeSeconds') ?? 0;

      const trackElements = getTCXTracks(lapElement);
      let firstTime = Infinity, lastTime = -Infinity, firstFraction = 0, lastFraction = 0;

      for (const track of trackElements) for (const point of getTCXTrackPoints(track)) {
        const timing = parseXMLPointTime(uniqueChild(point, 'Time', [point.namespaceURI || ''])?.textContent ?? undefined);

        if (!timing) continue;
        const { timestamp, fraction } = timing;

        if (timestamp < firstTime || timestamp === firstTime && fraction < firstFraction) {
          firstTime = timestamp;
          firstFraction = fraction;
        }

        if (timestamp > lastTime || timestamp === lastTime && fraction > lastFraction) {
          lastTime = timestamp;
          lastFraction = fraction;
        }
      }
      // Tracks can be separated by pauses or arrive out of order. Bound the whole
      // lap once, retaining its explicit start even when the first sample is late.

      const rawStart = parseXMLPointTime(lapElement.getAttribute('StartTime') ?? undefined);
      const lapStart = rawStart?.timestamp ?? NaN;
      // Some exporters leave later lap starts on a timer clock after a pause.
      // Prefer their own recorded start when the stated start overlaps a prior
      // lap but all their points unambiguously follow that lap's end.

      const overlapsPreviousLap = previousEnd && rawStart && Number.isFinite(firstTime) && compareXMLPointTime(rawStart, previousEnd) < 0 &&
        compareXMLPointTime({ timestamp: firstTime, fraction: firstFraction }, previousEnd) >= 0;

      const useExplicitStart = Number.isFinite(lapStart) && !overlapsPreviousLap;
      const startDate = new Date(useExplicitStart ? lapStart : Number.isFinite(firstTime) ? firstTime : 0);
      const startFraction = useExplicitStart ? rawStart!.fraction : firstFraction;

      const lastOffset = Number.isFinite(lastTime) ? shiftRecordingTime(lastTime - +startDate, lastFraction) : startFraction;
      const trackElapsedMs = Math.max(0, shiftRecordingTime(lastOffset, -startFraction));
      const trackElapsed = secondsFromMilliseconds(trackElapsedMs);
      const timerDefinesElapsed = sourceTimerTime >= trackElapsed;
      const elapsedMs = timerDefinesElapsed ? millisecondsFromSeconds(sourceTimerTime) : trackElapsedMs;
      const elapsedTime = timerDefinesElapsed ? sourceTimerTime : trackElapsed;
      const timerTime = sourceTimerTime || elapsedTime;

      // Active or rest lap?
      const distance = ownedNonnegative(lapElement, 'DistanceMeters');
      const maximumSpeed = ownedNonnegative(lapElement, 'MaximumSpeed');
      const lapAvgSpeed = ownedAverageSpeed(lapElement);
      const isActiveLap = this.isActiveLap(lapElement) || (lapAvgSpeed ?? 0) > 0;

      const inferredPoolMovement = (activityType === ActivityTypes.Swimming || activityType === ActivityTypes.OpenWaterSwimming) &&
        distance === null && maximumSpeed === null && lapAvgSpeed === null;

      const endPosition = shiftRecordingTime(startFraction, elapsedMs);
      const endDate = new Date(+startDate + Math.floor(endPosition));
      const lap = new Lap(startDate, endDate, lapIndex + 1, LapTypes.AutoLap);
      const endOffset = shiftRecordingTime(endPosition, -(+endDate - +startDate));

      previousEnd = { timestamp: +endDate, fraction: endOffset };

      if (startFraction !== 0 || endOffset !== 0) setRowRecordingBounds(lap, startFraction, endOffset);

      addGeneratedStat(lap, new DataElapsedTime(elapsedTime));

      for (const stat of [new DataDuration(timerTime), new DataTimerTime(timerTime)]) {
        if (sourceTimerTime > 0) lap.addStat(stat);
        else addGeneratedStat(lap, stat);
      }

      addGeneratedStat(lap, new DataPause(shiftRecordingTime(elapsedTime, -timerTime)));

      // Assign is active lap status
      if (!inferredPoolMovement) lap.addStat(new DataActiveLap(isActiveLap));

      if (lapElement.getElementsByTagName('TriggerMethod')[0]) {
        lap.type = LapTypes[<keyof typeof LapTypes>lapElement.getElementsByTagName('TriggerMethod')[0].textContent];
      }

      if (lapElement.getElementsByTagName('Calories')[0]) {
        lap.addStat(new DataEnergy(Number(lapElement.getElementsByTagName('Calories')[0].textContent)));
      }

      if (distance !== null) lap.addStat(new DataDistance(distance));

      if (maximumSpeed !== null) lap.addStat(new DataSpeedMax(maximumSpeed));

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

      if (lapAvgSpeed !== null) lap.addStat(new DataSpeedAvg(lapAvgSpeed));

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

      lapArray.push(lap);

      return lapArray;
    }, []);
  }
}
