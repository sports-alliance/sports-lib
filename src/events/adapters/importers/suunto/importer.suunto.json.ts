import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { EventInterface } from '../../../event.interface';
import { SuuntoSampleMapper as sourceSampleMapper } from './suunto-source-mappings';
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
    return readSuuntoJSON(jsonString, options);
  }
}

/** Internal adapter entry retaining original SML source positions and precision. */
export function getSuuntoFromAdapterJSONString(jsonString: string, options: ActivityParsingOptions, sourceRecords: readonly SuuntoSourceRecord[]): Promise<EventInterface> {
  return readSuuntoJSON(jsonString, options, sourceRecords);
}

function readSuuntoJSON(jsonString: string, options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT, sourceRecords?: readonly SuuntoSourceRecord[]): Promise<EventInterface> {
  return import('./suunto-json-reader').then(({ SuuntoJSONReader }) => SuuntoJSONReader.getFromJSONString(jsonString, options, sourceRecords));
}

export { SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './suunto-source-mappings';

export const SuuntoSampleMapper: {
  dataType: string;
  sampleField: string;
  convertSampleValue(value: number): number;
  isSampleValueValid?(value: unknown): boolean;
}[] = sourceSampleMapper;
