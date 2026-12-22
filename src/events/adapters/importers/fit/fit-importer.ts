import { EventInterface } from '../../../event.interface';
import { CreatorInterface } from '../../../../creators/creator.interface';
import { ActivityInterface } from '../../../../activities/activity.interface';
import { DataInterface } from '../../../../data/data.interface';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { FITCreatorMapper } from '../../../../fit/fit-creator.mapper';
import { Buffer } from 'buffer';
import { getStreamSelectionFromOptions } from '../../../../streams/stream.selection';
import { getFitStatsFromObject } from './fit-summary';

export class EventImporterFIT {
  /** Import file-scoped calibration and combine complementary records before
   * sensor padding. Recorded pool HR retains explicit dropout boundaries;
   * generated swim samples cannot extend past their owning lap or session.
   * Shared pool timestamps need consecutive-length corroboration before elapsed
   * time supplies an endpoint. Incomplete source lengths cannot generate distance.
   * Reject explicit non-activity file types before recovering missing sessions.
   * Retain a sole session's full chronology when ordered records and complete
   * timer intervals corroborate it, preserving active time and duration limits.
   * Whole-workout timing recovery and pool timing rejection decline when an explicit
   * activity session count contradicts the sole decoded session or multiple activity summaries exist;
   * absent counts stay compatible.
   * Recover premature ends or delayed saves only with independent timing and
   * distance evidence; multisport start recovery requires disjoint ownership.
   * Zero-distance delayed saves additionally need a declared sole session and
   * complete zero counters; missing distance does not establish this evidence.
   * A corroborated missing final session is retained as Unknown Sport without
   * moving earlier records or laps, or inferring sport-specific calibration.
   * Recovered legs do not inherit sport-only activity metrics; user metrics
   * require a unique explicit start matching the recovered leg. Invalid record power
   * balance is missing on both sides; total recorded power and valid 0–100% balance remain intact. */
  static async getFromArrayBuffer(
    arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    name = 'New Event'
  ): Promise<EventInterface> {
    const streamSelection = getStreamSelectionFromOptions(options);
    const { FITActivityReader } = await import('./fit-activity-reader');

    return FITActivityReader.getFromArrayBuffer(this, arrayBuffer, options, name, streamSelection);
  }

  public static getStatsFromObject(object: any, activity: ActivityInterface, isLap: boolean): DataInterface[] {
    return getFitStatsFromObject(object, activity, isLap);
  }

  public static getCreatorFromFitDataObject(fitDataObject: any): CreatorInterface {
    return FITCreatorMapper.getCreatorFromFitDataObject(fitDataObject);
  }
}

export interface FITFileActivityEvent {
  event: string;
  timestamp: Date;
  event_type: 'start' | 'stop' | 'stop_all' | 'stop_disable' | 'stop_disable_all';
  data: number;
}
