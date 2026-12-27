import type { EventInterface } from '../../../event.interface';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { ownedNonnegative } from './tcx.compatibility';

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
    const { TCXActivityReader } = await import('./tcx-activity-reader');

    return TCXActivityReader.read(xml, options, name, this);
  }
}
