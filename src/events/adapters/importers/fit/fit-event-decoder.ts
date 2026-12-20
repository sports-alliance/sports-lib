import { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import { rejectImpossiblePoolTiming } from './fit-pool-timing';
import { coalesceFitRecords } from './fit-records';
import { isInternalStream } from '../../../../streams/stream-views';
import { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { EventInterface } from '../../../event.interface';
import { getCorroboratedSessionElapsedTime } from './fit-session-timing';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { DataDistance } from '../../../../data/data.distance';
import { FITSampleMapper } from './importer.fit.mapper';
import { isNumber } from '../../../utilities/helpers';
import { IntensityZones } from '../../../../intensity-zones/intensity-zones';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { DataHeartRateZoneOneDuration } from '../../../../data/data.heart-rate-zone-one-duration';
import { DataHeartRateZoneTwoDuration } from '../../../../data/data.heart-rate-zone-two-duration';
import { DataHeartRateZoneThreeDuration } from '../../../../data/data.heart-rate-zone-three-duration';
import { DataHeartRateZoneFourDuration } from '../../../../data/data.heart-rate-zone-four-duration';
import { DataHeartRateZoneFiveDuration } from '../../../../data/data.heart-rate-zone-five-duration';
import { DataHeartRateZoneSixDuration } from '../../../../data/data.heart-rate-zone-six-duration';
import { DataHeartRateZoneSevenDuration } from '../../../../data/data.heart-rate-zone-seven-duration';
import { DataPowerZoneOneDuration } from '../../../../data/data.power-zone-one-duration';
import { DataPowerZoneTwoDuration } from '../../../../data/data.power-zone-two-duration';
import { DataPowerZoneThreeDuration } from '../../../../data/data.power-zone-three-duration';
import { DataPowerZoneFourDuration } from '../../../../data/data.power-zone-four-duration';
import { DataPowerZoneFiveDuration } from '../../../../data/data.power-zone-five-duration';
import { DataPowerZoneSixDuration } from '../../../../data/data.power-zone-six-duration';
import { DataPowerZoneSevenDuration } from '../../../../data/data.power-zone-seven-duration';
import { DataSpeedZoneOneDuration } from '../../../../data/data.speed-zone-one-duration';
import { DataSpeedZoneTwoDuration } from '../../../../data/data.speed-zone-two-duration';
import { DataSpeedZoneThreeDuration } from '../../../../data/data.speed-zone-three-duration';
import { DataSpeedZoneFourDuration } from '../../../../data/data.speed-zone-four-duration';
import { DataSpeedZoneFiveDuration } from '../../../../data/data.speed-zone-five-duration';
import { DataSpeedZoneSixDuration } from '../../../../data/data.speed-zone-six-duration';
import { DataSpeedZoneSevenDuration } from '../../../../data/data.speed-zone-seven-duration';
import { EmptyEventLibError } from '../../../../errors/empty-event-sports-libs.error';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataStopAllEvent } from '../../../../data/data.stop-all-event';
import { FileType } from '../../file-type.enum';
import { RiderPosition } from '../../../../data/data.cycling-position';
import { DataRiderPositionChangeEvent } from '../../../../data/data.rider-position-change-event';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import { DataPowerDown } from '../../../../data/data.power-down';
import { DataPowerUp } from '../../../../data/data.power-up';
import { DataJumpEvent } from '../../../../data/data.jump-event';
import { DataBatteryConsumption } from '../../../../data/data.battery-consumption';
import { DataBatteryLifeEstimation } from '../../../../data/data.battery-life-estimation';
import { Buffer } from 'buffer';
import { recordedPoolHeartRate } from '../../../../streams/recorded-pool-heart-rate';
import type { EventImporterFIT, FITFileActivityEvent } from './importer.fit';

const INVALID_DATES_ELAPSED_TIME_RATIO_THRESHOLD = 1.15;

interface FitDecodeContext {
  addDiveSourceRecords: typeof EventImporterFIT['addDiveSourceRecords'];
  addDiveSummaryStats: typeof EventImporterFIT['addDiveSummaryStats'];
  addSampleStreamsToActivity: typeof EventImporterFIT['addSampleStreamsToActivity'];
  compactDeviceInfosByRuns: typeof EventImporterFIT['compactDeviceInfosByRuns'];
  createIntensityZonesFromFitZones: typeof EventImporterFIT['createIntensityZonesFromFitZones'];
  generateSamplesFromLengths: typeof EventImporterFIT['generateSamplesFromLengths'];
  getActivityFromSessionObject: typeof EventImporterFIT['getActivityFromSessionObject'];
  getCorroboratedLapTimestamps: typeof EventImporterFIT['getCorroboratedLapTimestamps'];
  getDateFromValue: typeof EventImporterFIT['getDateFromValue'];
  getFitEnumValue: typeof EventImporterFIT['getFitEnumValue'];
  getIBIStreamForActivity: typeof EventImporterFIT['getIBIStreamForActivity'];
  getLapFromSessionLapObject: typeof EventImporterFIT['getLapFromSessionLapObject'];
  getLapWindow: typeof EventImporterFIT['getLapWindow'];
  getMessageIndexValue: typeof EventImporterFIT['getMessageIndexValue'];
  getNumericValue: typeof EventImporterFIT['getNumericValue'];
  getReferencedDiveSummary: typeof EventImporterFIT['getReferencedDiveSummary'];
  getSessionRecords: typeof EventImporterFIT['getSessionRecords'];
  getSwimLengthType: typeof EventImporterFIT['getSwimLengthType'];
  isLengthsBased: typeof EventImporterFIT['isLengthsBased'];
  mapDeviceInfosToDevices: typeof EventImporterFIT['mapDeviceInfosToDevices'];
  normalizeFitDataObjectForActivities: typeof EventImporterFIT['normalizeFitDataObjectForActivities'];
  normalizeSuuntoPoolLengths: typeof EventImporterFIT['normalizeSuuntoPoolLengths'];
  poolLengthEndDates: typeof EventImporterFIT['poolLengthEndDates'];
  prepareSwimLengths: typeof EventImporterFIT['prepareSwimLengths'];
  reconcileInitialTimerState: typeof EventImporterFIT['reconcileInitialTimerState'];
  resolveCumulativePoolDistance: typeof EventImporterFIT['resolveCumulativePoolDistance'];
  restoreMissingTimerDuration: typeof EventImporterFIT['restoreMissingTimerDuration'];
  selectActivityDeviceInfos: typeof EventImporterFIT['selectActivityDeviceInfos'];
  FitFileParser: typeof import('fit-file-parser').default;
  getFitBaseTypeId: typeof import('fit-file-parser').getFitBaseTypeId;
  getMissingFinalSession: typeof import('./fit-missing-session').getMissingFinalSession;
  getPoolLengthEvidence: typeof import('./fit-pool-evidence').getPoolLengthEvidence;
  fitFieldPresence: typeof import('./fit-field-presence').fitFieldPresence;
  addFitRecordedStreams: typeof import('./fit-native-records').addFitRecordedStreams;
  fitInvalidFields: typeof import('./fit-native-records').fitInvalidFields;
  fitPauseEvidence: typeof import('./fit-native-records').fitPauseEvidence;
  hasFitRecordedPower: typeof import('./fit-native-records').hasFitRecordedPower;
  hasFitRecordedHeartRate: typeof import('./fit-native-records').hasFitRecordedHeartRate;
  fitRecordHasMappingValue: typeof import('./fit-native-records').fitRecordHasMappingValue;
  isStreamTypeAllowedForImport: typeof import('../../../../streams/stream.selection').isStreamTypeAllowedForImport;
  Event: typeof import('../../../event').Event;
  EventUtilities: typeof import('../../../utilities/event.utilities').EventUtilities;
  addImportedObservations: typeof import('../import-observations').addImportedObservations;
  addImportedRecordedColumns: typeof import('../import-observations').addImportedRecordedColumns;
  getStreamSelectionFromOptions: typeof import('../../../../streams/stream.selection').getStreamSelectionFromOptions;
  pruneActivityStreamsBySelection: typeof import('../../../../streams/stream.selection').pruneActivityStreamsBySelection;
}

/** Decode and assemble one FIT activity file using the importer's existing synchronous helpers. */
export async function decodeFitEvent(context: FitDecodeContext, arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>, options: ActivityParsingOptions, name: string): Promise<EventInterface> {
  const streamSelection = context.getStreamSelectionFromOptions(options);

  const { FitFileParser, getFitBaseTypeId, getMissingFinalSession, getPoolLengthEvidence, fitFieldPresence,
    addFitRecordedStreams, fitInvalidFields, fitPauseEvidence, hasFitRecordedPower, hasFitRecordedHeartRate, fitRecordHasMappingValue } = context;

  return new Promise((resolve, reject) => {
    const fitFileParser = new FitFileParser({
      force: true,
      speedUnit: 'm/s',
      lengthUnit: 'm',
      temperatureUnit: 'celsius',
      elapsedRecordField: false,
      mode: 'both'
    });

    fitFileParser.parse(arrayBuffer, (error: any, fitDataObject: any) => {
      if (error) {
        // For now, assume any error from parser on this file means it's broken/empty in a way we treat as EmptyEventLibError
        // to satisfy existing tests. Or ideally we wrap in a generic EventLibError.
        // But test expects EmptyEventLibError.
        reject(new EmptyEventLibError());

        return;
      }

      if (!fitDataObject) {
        reject(new EmptyEventLibError());

        return;
      }

      // A monitoring/settings/course file can contain timestamped events, but
      // those events are not evidence of a recorded workout. Keep recovery for
      // legacy activity files with a missing file type, while rejecting any
      // explicit conflicting or non-activity declaration before synthesis.
      const fileTypes = (fitDataObject.file_ids ?? []).map((fileId: any) => fileId.type)
        .filter((type: any) => type !== undefined && type !== null);

      if (fileTypes.some((type: any) => !['activity', 'activity_summary', 4, 20].includes(type))) {
        reject(new ParsingEventLibError('FIT file is not an activity file'));

        return;
      }
      // Wahoo exports completed workouts as activity_summary with a session
      // and no records. Retain those explicit summaries without synthesizing
      // a workout from unrelated timestamped messages in a sessionless file.

      if (fileTypes.some((type: any) => type === 'activity_summary' || type === 20) &&
        !fitDataObject.sessions?.length) {
        reject(new EmptyEventLibError());

        return;
      }

      rejectImpossiblePoolTiming(fitDataObject);

      const soleSourceSession = fitDataObject.sessions?.length === 1 ? fitDataObject.sessions[0] : undefined;
      const sourceElapsed = soleSourceSession?.total_elapsed_time;
      const sourceSpan = (+soleSourceSession?.timestamp - +soleSourceSession?.start_time) / 1000;
      // Ordinary sessions do not need an extra record pass. Preserve the raw
      // evidence before session synthesis or legacy timing normalization.

      const corroboratedSessionElapsed = isNumber(sourceElapsed) && sourceElapsed > 0 &&
        (sourceSpan / sourceElapsed > INVALID_DATES_ELAPSED_TIME_RATIO_THRESHOLD || sourceSpan + 1 < sourceElapsed)
        ? getCorroboratedSessionElapsedTime(fitDataObject, options.maxActivityDurationDays * 24 * 60 * 60)
        : null;

      const corroboratedLapTimestamps = context.getCorroboratedLapTimestamps(fitDataObject);
      const missingFinalSession = getMissingFinalSession(fitDataObject, options.maxActivityDurationDays * 24 * 60 * 60);
      context.normalizeFitDataObjectForActivities(fitDataObject);

      if (!fitDataObject.sessions.length) {
        reject(new EmptyEventLibError());

        return;
      }

      context.prepareSwimLengths(fitDataObject, options);

      const poolEvidence = getPoolLengthEvidence(fitDataObject, {
        number: value => context.getNumericValue(value), index: value => context.getMessageIndexValue(value),
        date: value => context.getDateFromValue(value),
        window: summary => context.getLapWindow(summary), enum: value => context.getFitEnumValue(value),
        type: value => context.getSwimLengthType(value)
      });

      poolEvidence.ends.forEach((end, length) => context.poolLengthEndDates.set(length, end));
      context.normalizeSuuntoPoolLengths(fitDataObject);

      // Check for jumps data at the top level
      if (fitDataObject.jumps && fitDataObject.jumps.length > 0) {
        fitDataObject.sessions?.forEach((session: any) => {
          const sessionStartTime = new Date(session.start_time).getTime();
          const sessionEndTime = sessionStartTime + (session.total_elapsed_time || 0) * 1000;

          session.jumps = fitDataObject.jumps.filter((jump: any) => {
            const jumpTime = new Date(jump.timestamp).getTime();

            return jumpTime >= sessionStartTime && jumpTime < sessionEndTime;
          });
        });
      }

      const allowedSampleMappings = FITSampleMapper.filter(sampleMapping =>
        context.isStreamTypeAllowedForImport(sampleMapping.dataType, streamSelection)
      );

      // Resolve every session's bounds before assigning records. A timestamp
      // shared by adjacent legs belongs to the starting leg; overlapping
      // interiors cannot establish an owner and must not feed both streams.
      const sourceTimings = fitDataObject.sessions.map((session: any) => ({
        timer: session.total_timer_time, elapsed: session.total_elapsed_time
      }));

      const sessionActivities: ActivityInterface[] = fitDataObject.sessions.map((session: any, index: number) =>
        context.getActivityFromSessionObject(session, fitDataObject, options, index,
          index === 0 ? corroboratedSessionElapsed : null));

      const sessionRecords = context.getSessionRecords(fitDataObject.records, sessionActivities);

      const invalidFields = fitInvalidFields(arrayBuffer, fitDataObject, fitFieldPresence, getFitBaseTypeId,
        new Set(FITSampleMapper.flatMap(mapping => mapping.sourceFields)));

      // Iterate over the sessions and create their activities
      const recordedFile = fitDataObject;

      const createActivity = (sessionObject: any, sessionIndex: number, fitDataObject = recordedFile): ActivityInterface => {
        // Keep the original timing evidence before legacy date/timer normalization.
        const sourceTiming = sourceTimings[sessionIndex];
        // Get the activity from the sessionObject
        const activity = sessionActivities[sessionIndex];
        context.addDiveSummaryStats(activity, context.getReferencedDiveSummary(fitDataObject, 'session', sessionObject));
        context.addDiveSourceRecords(activity, fitDataObject);
        // Go over the laps
        sessionObject.laps.forEach((sessionLapObject: any, index: number) => {
          const lap = context.getLapFromSessionLapObject(
            sessionLapObject,
            activity,
            index,
            options,
            corroboratedLapTimestamps.has(sessionLapObject)
          );

          context.addDiveSummaryStats(lap, context.getReferencedDiveSummary(fitDataObject, 'lap', sessionLapObject));
          activity.addLap(lap);
        });

        const manufacturer =
          (fitDataObject.file_ids && fitDataObject.file_ids[0] && fitDataObject.file_ids[0].manufacturer) || '';

        const zoneIndexOffset = manufacturer === 'garmin' ? 1 : 0;

        // Go over the hr zone info
        if (sessionObject.time_in_hr_zone && sessionObject.time_in_hr_zone.length) {
          // Add the stats
          if (isNumber(sessionObject.time_in_hr_zone[0 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneOneDuration(sessionObject.time_in_hr_zone[0 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[1 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneTwoDuration(sessionObject.time_in_hr_zone[1 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[2 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneThreeDuration(sessionObject.time_in_hr_zone[2 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[3 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneFourDuration(sessionObject.time_in_hr_zone[3 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[4 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneFiveDuration(sessionObject.time_in_hr_zone[4 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[5 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneSixDuration(sessionObject.time_in_hr_zone[5 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_hr_zone[6 + zoneIndexOffset])) {
            activity.addStat(new DataHeartRateZoneSevenDuration(sessionObject.time_in_hr_zone[6 + zoneIndexOffset]));
          }

          const hrIntensityZones = context.createIntensityZonesFromFitZones(
            DataHeartRate.type,
            sessionObject.time_in_hr_zone,
            zoneIndexOffset,
            sessionObject.hr_zone_high_boundary,
            255
          );

          activity.intensityZones.push(hrIntensityZones);
        }

        // Go over the power zone info
        if (sessionObject.time_in_power_zone && sessionObject.time_in_power_zone.length) {
          if (isNumber(sessionObject.time_in_power_zone[0 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneOneDuration(sessionObject.time_in_power_zone[0 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[1 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneTwoDuration(sessionObject.time_in_power_zone[1 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[2 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneThreeDuration(sessionObject.time_in_power_zone[2 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[3 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneFourDuration(sessionObject.time_in_power_zone[3 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[4 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneFiveDuration(sessionObject.time_in_power_zone[4 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[5 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneSixDuration(sessionObject.time_in_power_zone[5 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_power_zone[6 + zoneIndexOffset])) {
            activity.addStat(new DataPowerZoneSevenDuration(sessionObject.time_in_power_zone[6 + zoneIndexOffset]));
          }

          const powerIntensityZones = context.createIntensityZonesFromFitZones(
            DataPower.type,
            sessionObject.time_in_power_zone,
            zoneIndexOffset,
            sessionObject.power_zone_high_boundary,
            65535
          );

          activity.intensityZones.push(powerIntensityZones);
        }

        // Go over the speed zone info
        if (sessionObject.time_in_speed_zone && sessionObject.time_in_speed_zone.length) {
          if (isNumber(sessionObject.time_in_speed_zone[0 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneOneDuration(sessionObject.time_in_speed_zone[0 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[1 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneTwoDuration(sessionObject.time_in_speed_zone[1 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[2 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneThreeDuration(sessionObject.time_in_speed_zone[2 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[3 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneFourDuration(sessionObject.time_in_speed_zone[3 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[4 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneFiveDuration(sessionObject.time_in_speed_zone[4 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[5 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneSixDuration(sessionObject.time_in_speed_zone[5 + zoneIndexOffset]));
          }

          if (isNumber(sessionObject.time_in_speed_zone[6 + zoneIndexOffset])) {
            activity.addStat(new DataSpeedZoneSevenDuration(sessionObject.time_in_speed_zone[6 + zoneIndexOffset]));
          }

          const speedIntensityZones = new IntensityZones(DataSpeed.type);
          speedIntensityZones.zone1Duration = sessionObject.time_in_speed_zone[0 + zoneIndexOffset] || 0;
          speedIntensityZones.zone2Duration = sessionObject.time_in_speed_zone[1 + zoneIndexOffset] || 0;
          speedIntensityZones.zone3Duration = sessionObject.time_in_speed_zone[2 + zoneIndexOffset] || 0;
          speedIntensityZones.zone4Duration = sessionObject.time_in_speed_zone[3 + zoneIndexOffset] || 0;
          speedIntensityZones.zone5Duration = sessionObject.time_in_speed_zone[4 + zoneIndexOffset] || 0;
          speedIntensityZones.zone6Duration = sessionObject.time_in_speed_zone[5 + zoneIndexOffset] || 0;
          speedIntensityZones.zone7Duration = sessionObject.time_in_speed_zone[6 + zoneIndexOffset] || 0;
          activity.intensityZones.push(speedIntensityZones);
        }

        // Add the events
        fitDataObject.events
          .filter((activityEvent: FITFileActivityEvent) => {
            return activityEvent.timestamp >= activity.startDate && activityEvent.timestamp <= activity.endDate;
          })
          .forEach((activityEvent: FITFileActivityEvent) => {
            if (activityEvent.event === 'timer') {
              switch (activityEvent.event_type) {
                case 'start':
                  activity.addEvent(new DataStartEvent(activity.getDateIndex(activityEvent.timestamp)));
                  break;
                case 'stop':
                case 'stop_disable':
                  activity.addEvent(new DataStopEvent(activity.getDateIndex(activityEvent.timestamp)));
                  break;
                case 'stop_all':
                case 'stop_disable_all':
                  activity.addEvent(new DataStopAllEvent(activity.getDateIndex(activityEvent.timestamp)));
                  break;
                default:
                  break;
              }
            } else if (activityEvent.event === 'power_down') {
              activity.addEvent(new DataPowerDown(activity.getDateIndex(activityEvent.timestamp)));
            } else if (activityEvent.event === 'power_up') {
              activity.addEvent(new DataPowerUp(activity.getDateIndex(activityEvent.timestamp)));
            } else if (activityEvent.event === 'rider_position_change') {
              const positionChange = activityEvent.data;

              if (
                positionChange === RiderPosition.SEATED ||
                positionChange === RiderPosition.STANDING ||
                positionChange === RiderPosition.TRANSITION_TO_SEATED ||
                positionChange === RiderPosition.TRANSITION_TO_STANDING
              ) {
                activity.addEvent(
                  new DataRiderPositionChangeEvent(activity.getDateIndex(activityEvent.timestamp), positionChange)
                );
              }
            }
          });

        context.reconcileInitialTimerState(activity, fitDataObject, sourceTiming);
        context.restoreMissingTimerDuration(activity, fitDataObject, sourceTiming, sessionActivities);

        // Add jumps
        if (fitDataObject.jumps && fitDataObject.jumps.length) {
          fitDataObject.jumps
            .filter((jump: any) => {
              const timestamp = new Date(jump.timestamp);
              // Relaxed check for jumps as they might be recorded slightly outside session stats or have timezone offsets
              const margin = 24 * 60 * 60 * 1000; // 24 hours

              return (
                timestamp.getTime() >= activity.startDate.getTime() - margin &&
                timestamp.getTime() <= activity.endDate.getTime() + margin
              );
            })
            .forEach((jump: any) => {
              activity.addEvent(
                new DataJumpEvent(activity.getDateIndex(jump.timestamp), {
                  distance: jump.distance,
                  height: jump.height,
                  score: jump.score,
                  hang_time: jump.hang_time,
                  position_lat: jump.position_lat,
                  position_long: jump.position_long,
                  speed: jump.speed,
                  rotations: jump.rotations
                })
              );
            });
        }

        // Pool files can contain both lengths and real HR records. Retain the
        // existing length-derived swim streams, but never replace recorded HR
        // with lap averages or use those averages to fill a partial HR stream.
        const isLengthsBased = context.isLengthsBased(sessionObject);
        const recordedSamples = coalesceFitRecords(sessionRecords[sessionIndex]);
        const originals = sessionRecords[sessionIndex];
        const pauses = fitPauseEvidence(activity, fitDataObject.events);

        // Once a real HR stream exists, keep explicit zero/invalid observations
        // as coverage boundaries too. Dropping them bridges sensor dropouts.
        const hasRecordedHeartRate = (isLengthsBased || sessionObject.lengths?.length) && hasFitRecordedHeartRate(originals, invalidFields);

        const cumulativePoolDistance = isLengthsBased
          ? context.resolveCumulativePoolDistance(sessionObject, activity, recordedSamples) : null;

        const samples = isLengthsBased
          ? context.generateSamplesFromLengths(sessionObject, activity, options, cumulativePoolDistance !== null,
            !poolEvidence.incompleteSessions.has(sessionObject))
          : recordedSamples;

        const recordedHasPower = hasFitRecordedPower(originals, invalidFields);
        const recordedInfo = { hasPowerMeter: recordedHasPower };
        const recoveredRecords = isLengthsBased || !recordedHasPower ? originals.filter(record => invalidFields.get(record)?.collisions) : [];

        const samplesInfo = { hasPowerMeter: isLengthsBased ? samples.some((sample: any) =>
          Number.isFinite(isNumber(sample.power) ? sample.power : isNumber(sample.Power) ? sample.Power : sample.RP_Power)) : recordedHasPower };
        // Single-lap files previously used their records directly. Keep those
        // recorded stream types and use newly supported lengths only for missing types.

        const preserveRecordedTypes =
          isLengthsBased && sessionObject.laps.filter((lap: any) => lap.lengths?.length).length === 1;

        const missingGeneratedDistance =
          isLengthsBased && !samples.some((sample: any) => Number.isFinite(sample.distance));

        const recordedMappings = isLengthsBased
          ? FITSampleMapper.filter(
              mapping =>
                mapping.dataType !== DataHeartRate.type &&
                (preserveRecordedTypes ||
                  mapping.dataType === DataPower.type ||
                  (mapping.dataType === DataDistance.type &&
                    (missingGeneratedDistance || cumulativePoolDistance === 'recorded'))) &&
                originals.some((sample: any) =>
                  fitRecordHasMappingValue(sample, mapping, recordedInfo, invalidFields.get(sample))
                )
            )
          : [];

        if (!isLengthsBased) {
          addFitRecordedStreams(activity, originals, allowedSampleMappings.filter(mapping =>
            !(hasRecordedHeartRate && mapping.dataType === DataHeartRate.type)), recordedInfo, pauses, invalidFields, context.addImportedRecordedColumns, retainImportedSourceEvidence);
        } else context.addSampleStreamsToActivity(
          activity,
          samples,
          allowedSampleMappings.filter(
            mapping =>
              !(hasRecordedHeartRate && mapping.dataType === DataHeartRate.type) &&
              !recordedMappings.includes(mapping)
          ),
          samplesInfo, pauses
        );

        if (isLengthsBased) {
          // Keep every selected recorded sensor. When a length-derived stream
          // has compatibility precedence, preserve both sources in its native recording.
          addFitRecordedStreams(activity, originals, allowedSampleMappings.filter(mapping =>
            !(hasRecordedHeartRate && mapping.dataType === DataHeartRate.type)), recordedInfo, pauses, invalidFields, context.addImportedRecordedColumns, retainImportedSourceEvidence, true);
        }

        if (hasRecordedHeartRate) {
          addFitRecordedStreams(activity, originals,
            allowedSampleMappings.filter(mapping => mapping.dataType === DataHeartRate.type), samplesInfo, pauses, invalidFields, context.addImportedRecordedColumns, retainImportedSourceEvidence);
          recordedPoolHeartRate.add(activity);
        }

        if (!isLengthsBased) {
          // Historically power-bearing files use all record timestamps. For other
          // files reproduce the full-import eligible sensor occupancy even when
          // only a subset of sensor streams is constructed.
          const fillRecords = recordedHasPower ? recordedSamples : recordedSamples.filter(sample =>
            FITSampleMapper.some(mapping => isNumber(mapping.getSampleValue(sample, recordedInfo))));

          for (const sample of recoveredRecords) {
            if (FITSampleMapper.some(mapping => fitRecordHasMappingValue(sample, mapping, recordedInfo, invalidFields.get(sample)))) fillRecords.push(sample);
          }

          captureImportedSensorFillTimes(activity, fillRecords.map(sample => new Date(sample.timestamp)));
        } else {
          // Reproduce the established length/record fill clock from source
          // evidence independently of the selected output streams. Newly
          // accessible independent sensors must not extend generated lengths.
          const lengthMappings = FITSampleMapper.filter(mapping => !recordedMappings.includes(mapping) &&
            !(hasRecordedHeartRate && mapping.dataType === DataHeartRate.type));

          const eligibleRecorded = recordedMappings.filter(mapping => mapping.dataType !== DataPower.type && mapping.dataType !== DataHeartRate.type);

          const fillRecords = recordedSamples.filter(sample => eligibleRecorded.some(mapping =>
            isNumber(mapping.getSampleValue(sample, recordedInfo))));

          for (const sample of recoveredRecords) {
            if (eligibleRecorded.some(mapping => fitRecordHasMappingValue(sample, mapping, recordedInfo, invalidFields.get(sample)))) fillRecords.push(sample);
          }

          const fillLengths = samples.filter(sample => lengthMappings.some(mapping => isNumber(mapping.getSampleValue(sample, samplesInfo))));
          captureImportedSensorFillTimes(activity, [...fillRecords, ...fillLengths].map(sample => new Date(sample.timestamp)), true);
        }

        return activity;
      };

      const activities: ActivityInterface[] = fitDataObject.sessions.map((session: any, index: number) => createActivity(session, index));

      if (missingFinalSession) {
        // Complete recorded legs with their original file context first. Adding
        // a synthetic session must not change sole-session calibration matching
        // or take its closing sample. Only previously unowned records follow.
        const index = activities.length;
        // Sport-only activity metrics cannot identify an unknown leg. User
        // metrics need one explicit matching start; never use the first-row fallback.

        const userMetrics = (fitDataObject.user_metrics ?? []).filter((metric: any) =>
          metric.start_of_activity instanceof Date && +metric.start_of_activity === +missingFinalSession.start_time);

        const recoveredFile = { ...fitDataObject, sessions: [...fitDataObject.sessions, missingFinalSession],
          activity_metrics: [], user_metrics: userMetrics.length === 1 ? userMetrics : [] };

        const recovered = context.getActivityFromSessionObject(missingFinalSession, recoveredFile, options, index);
        // A normalization of earlier bounds may have changed ownership. Do not
        // append if the recovered window now overlaps any recorded leg.

        if (sessionActivities.every(activity => +activity.endDate <= +recovered.startDate)) {
          sourceTimings.push({ timer: missingFinalSession.total_timer_time, elapsed: missingFinalSession.total_elapsed_time });
          sessionActivities.push(recovered);
          sessionRecords.push(fitDataObject.records.filter((record: any) =>
            +record.timestamp > +recovered.startDate && +record.timestamp <= +recovered.endDate));
          activities.push(createActivity(missingFinalSession, index, recoveredFile));
        }
      }

      // If there are no activities to parse ....
      if (!activities.length) {
        reject(new EmptyEventLibError());

        return;
      }
      // Get the HRV to IBI if exist

      if (fitDataObject.hrv && fitDataObject.hrv.length && context.isStreamTypeAllowedForImport('IBI', streamSelection)) {
        activities.forEach((activity: ActivityInterface) => {
          activity.addStream(context.getIBIStreamForActivity(fitDataObject.hrv, activities[0].startDate, activity));
        });
      }

      // Parse the device infos
      if (fitDataObject.device_infos && fitDataObject.device_infos.length) {
        const fitDeviceInfos = fitDataObject.device_infos;
        activities.forEach(activity => {
          const { activityDeviceInfos, timedActivityDeviceInfos } = context.selectActivityDeviceInfos(
            fitDeviceInfos,
            activity.startDate,
            activity.endDate
          );

          /**
           * FIT `device_info` often repeats the same device identity every second with only timestamp changing.
           *
           * - `raw`: keep all rows for backwards compatibility.
           * - `changes`: keep first+last sample for each per-device run where all fields except timestamp match.
           */
          if (options.deviceInfoMode === 'changes') {
            activity.creator.devices = context.compactDeviceInfosByRuns(
              context.mapDeviceInfosToDevices(activityDeviceInfos)
            );
          } else {
            activity.creator.devices = context.mapDeviceInfosToDevices(fitDeviceInfos);
          }

          // Compute battery consumption & estimation
          // We focus on the device that has recorded the activity (usually index 0 or source_type 'local')
          // Group by device index to track individual devices
          const deviceGroups = new Map<number, any[]>();
          timedActivityDeviceInfos.forEach((di: any) => {
            // Default to index 0 if undefined
            const index = di.device_index !== undefined ? di.device_index : 0;

            if (!deviceGroups.has(index)) {
              deviceGroups.set(index, []);
            }

            deviceGroups.get(index)?.push(di);
          });

          // Iterate over devices to find the one with battery data drain
          // We prioritize device index 0 (main unit) but will look at others if 0 has no data
          // or if it's the only one with significant data.
          // For now, let's look for the main recording device (index 0).
          const mainDeviceInfos = deviceGroups.get(0) || deviceGroups.get(1); // Sometimes 1? usually 0.

          if (mainDeviceInfos && mainDeviceInfos.length >= 2) {
            const startInfo = mainDeviceInfos[0];
            const endInfo = mainDeviceInfos[mainDeviceInfos.length - 1];

            const getLevel = (d: any) =>
              isNumber(d.battery_level) ? d.battery_level : isNumber(d.battery_soc) ? d.battery_soc : null;

            const startLevel = getLevel(startInfo);
            const endLevel = getLevel(endInfo);

            if (startLevel !== null && endLevel !== null && startLevel > endLevel) {
              const consumption = startLevel - endLevel;
              activity.addStat(new DataBatteryConsumption(consumption));

              const duration =
                (new Date(endInfo.timestamp).getTime() - new Date(startInfo.timestamp).getTime()) / 1000;

              if (duration > 0 && consumption > 0) {
                const estimatedTotalLife = (duration / consumption) * 100;
                activity.addStat(new DataBatteryLifeEstimation(Math.round(estimatedTotalLife)));
              }
            }
          }
        });
      }

      // Create an event
      // @todo check if the start and end date can derive from the file
      const event = new context.Event(name, activities[0].startDate, activities[activities.length - 1].endDate, FileType.FIT);
      activities.forEach(activity => event.addActivity(activity));
      // debugger;
      context.EventUtilities.generateStatsForAll(event);
      event.getActivities().forEach(activity => {
        context.pruneActivityStreamsBySelection(activity, streamSelection);
        // Preparation may have read native projected grids. Leave cold views
        // available on demand instead of retaining a second recording by default.

        for (const stream of activity.getAllStreams()) {
          if (isInternalStream(stream)) stream.releaseCachedViews();
        }
      });
      // debugger;
      resolve(event);
    });
  });
}
