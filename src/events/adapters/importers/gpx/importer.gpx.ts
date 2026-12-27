import { secondsFromMilliseconds, shiftRecordingTime } from '../../../../streams/recording-clock';
import { addGeneratedStat } from '../../../../stats/generated-stat-ownership';
import { setReconstructedTiming } from '../../../utilities/tss/scoring-duration';
import { Activity } from '../../../../activities/activity';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { ActivityTypes, ActivityTypesHelper, StravaGPXTypes } from '../../../../activities/activity.types';
import { Creator } from '../../../../creators/creator';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { EmptyEventLibError } from '../../../../errors/empty-event-sports-libs.error';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import { getStreamSelectionFromOptions, pruneActivityStreamsBySelection } from '../../../../streams/stream.selection';
import { Event } from '../../../event';
import type { EventInterface } from '../../../event.interface';
import { EventUtilities } from '../../../utilities/event.utilities';
import { captureImportedSensorFillTimes } from '../../../utilities/imported-sensor-fill-times';
import { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import { FileType } from '../../file-type.enum';
import { addImportedRecordedColumns } from '../import-observations';
import { GXParser } from './gx-parser';

export class EventImporterGPX {
  /** Imports timed GPX tracks with original fractional observations, sensor evidence and segment breaks.
   * Supports directly owned v2 recorded speed, corroborated v1 exporter conventions in m/s and 13-digit Unix-millisecond point times.
   * Invalid point times fail before stream allocation. Historical source recovery requires original-file reparse. */
  static async getFromString(
    gpx: string,
    domParser?: any,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    name = 'New Event'
  ): Promise<EventInterface> {
    const { addGPXRecordedStreams, readGPXTrack, createGPXPointEvidenceReader } = await import('./gpx-native-records');
    const selection = getStreamSelectionFromOptions(options);
    const parsed: any = new GXParser(gpx, domParser, undefined, createGPXPointEvidenceReader);
    const tracks = parsed.trk || [];

    if (!tracks.length) {
      if (parsed.rte?.length) throw new ParsingEventLibError('No activities found in GPX; use importRoutesFromGPX for routes');
      throw new EmptyEventLibError();
    }

    const activities: ActivityInterface[] = [];

    for (const track of tracks) {
      const source = readGPXTrack(track);

      if (!source) continue;
      const rawType = Array.isArray(track.type) ? track.type[0] : track.type;
      let type = ActivityTypesHelper.resolveActivityType(rawType) || ActivityTypes.unknown;

      if (rawType && parsed.creator && parsed.creator.match(/StravaGPX/gi) !== null) type = StravaGPXTypes.map.get(parseInt(rawType, 10)) ?? type;
      const activity = new Activity(new Date(source.first), new Date(source.last), type, new Creator(parsed.creator), options, track.name?.[0] || '');
      addGPXRecordedStreams(activity, source, selection?.importAllowSet, addImportedRecordedColumns, retainImportedSourceEvidence, captureImportedSensorFillTimes);
      const elapsedTime = (source.last - source.first) / 1000;

      // A continuous GPX track uses elapsed timer time. Preserve its exact
      // bounds for later lifecycle operations while keeping legacy summaries.
      if (!source.multipleSegments)
        setReconstructedTiming(activity, secondsFromMilliseconds(shiftRecordingTime(shiftRecordingTime(source.last - source.first, source.lastFraction), -source.firstFraction)));
      const method = source.multipleSegments ? 'elapsed-date' : undefined;

      addGeneratedStat(activity, new DataElapsedTime(elapsedTime), method);
      addGeneratedStat(activity, new DataDuration(elapsedTime), method);
      addGeneratedStat(activity, new DataTimerTime(elapsedTime), method);
      activities.push(activity);
    }

    if (!activities.length) throw new ParsingEventLibError('No activities found in GPX; use importRoutesFromGPX for routes');
    const event = new Event(name, activities[0].startDate, activities[activities.length - 1].endDate, FileType.GPX);
    activities.forEach(activity => event.addActivity(activity));
    EventUtilities.generateStatsForAll(event);
    event.getActivities().forEach(activity => pruneActivityStreamsBySelection(activity, selection));

    return event;
  }
}
