import type { EventInterface } from '../../../event.interface';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';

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
    const { importGPX } = await import('./gpx-native-records');

    return importGPX(gpx, domParser, options, name);
  }
}
