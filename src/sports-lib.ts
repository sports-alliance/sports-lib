import { EventImporterGPX } from './events/adapters/importers/gpx/importer.gpx';
import { EventInterface } from './events/event.interface';
import { EventImporterTCX } from './events/adapters/importers/tcx/importer.tcx';
import { EventImporterFIT } from './events/adapters/importers/fit/fit-importer';
import type { FITChartRecording } from './events/adapters/importers/fit/fit-chart-recording';
import { getStreamSelectionFromOptions } from './streams/stream.selection';
import { EventImporterSuuntoJSON } from './events/adapters/importers/suunto/importer.suunto.json';
import { EventImporterJSON } from './events/adapters/importers/json/importer.json';
import { EventJSONInterface } from './events/event.json.interface';
import { ActivityParsingOptions } from './activities/activity-parsing-options';
import { RouteImporterGPX } from './routes/adapters/importers/gpx/importer.route.gpx';
import { RouteImporterJSON } from './routes/adapters/importers/json/importer.route.json';
import { RouteImporterFIT } from './routes/adapters/importers/fit/importer.route.fit';
import { RouteExporterGPX } from './routes/adapters/exporters/exporter.route.gpx';
import { RouteExporterFIT } from './routes/adapters/exporters/exporter.route.fit';
import { RouteParsingOptions } from './routes/route-parsing-options';
import { RouteFileInterface } from './routes/route-file.interface';
import { RouteFileJSONInterface } from './routes/route-file.json.interface';

/**
 * Primary facade for importing activities and routes, exporting route files, and restoring
 * Sports Lib's native JSON representation.
 */
export class SportsLib {
  /**
   * Parses timed GPX activities, retaining original fractional observations, coordinate pairs, segment breaks and eligible sensor evidence.
   * @param gpxString
   * @param options
   * @param domParser custom DOMParser (case of NodeJs usage)
   */
  public static importFromGPX(
    gpxString: string,
    domParser?: any,
    options?: ActivityParsingOptions
  ): Promise<EventInterface> {
    return EventImporterGPX.getFromString(gpxString, domParser, options);
  }

  /**
   * Imports a TCX event with native fractional timestamps, original Track ownership,
   * and supplied field evidence. Separate Tracks within a lap break recording continuity.
   * Each trackpoint prefers valid direct Cadence, including zero,
   * and falls back to its own wrapped Extensions/TPX/RunCadence without scaling.
   * Set `options.tcx.inferIndoorWithoutPosition` to false to keep the resolved sport
   * when an activity has no recorded positions.
   * @param xmlDocument Parsed TCX document.
   * @param options
   * @returns An event that can include summary laps without tracks. For documents containing
   * activities, the promise rejects with `EVENT_EMPTY_ERROR` if all lack laps or
   * `PARSING_LIB_ERROR` if only some do. Neither error contains a partial event.
   */
  public static importFromTCX(xmlDocument: XMLDocument, options?: ActivityParsingOptions): Promise<EventInterface> {
    return EventImporterTCX.getFromXML(xmlDocument, options);
  }

  /**
   * Parses and returns an event using FIT format.
   * Credible session timestamps remain authoritative without duration summaries. Record-based date recovery
   * is scoped to the session; whole-file record bounds are used only when there is a sole session.
   * Pool length endpoints and generated samples respect the resolved lap/session bounds and active timer limits.
   * Explicit non-activity file types are rejected; missing file types retain legacy activity recovery.
   * Completed activity_summary files require recorded sessions and do not use sessionless recovery.
   * Use importRoutesFromFit for FIT courses.
   * @param arrayBuffer
   * @param options
   */
  public static importFromFit(
    arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>,
    options?: ActivityParsingOptions
  ): Promise<EventInterface> {
    return EventImporterFIT.getFromArrayBuffer(arrayBuffer, options);
  }

  /** Read selected FIT charts and maps alongside an independently loaded saved summary.
   * Uses the ordinary FIT importer's selection, preparation and error semantics, without calculating activity,
   * lap or event summaries. The immutable result has no editable recording or saved activity identity.
   * @param arrayBuffer Original FIT bytes.
   * @param options Activity stream selection, smoothing, duration and device metadata options.
   */
  public static async readFitChartData(
    arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT
  ): Promise<FITChartRecording> {
    const streamSelection = getStreamSelectionFromOptions(options);
    const { FITActivityReader } = await import('./events/adapters/importers/fit/fit-activity-reader');

    return FITActivityReader.readChartData(EventImporterFIT, arrayBuffer, options, streamSelection);
  }

  /**
   * Parses and returns an event using Suunto format. Mixed-sport pace calibration must belong to the individual leg;
   * unscoped header speed-zone boundaries are retained only for files with one resolved sport type.
   * Retains source endurance summaries and supports selective streams.
   * EnduranceDistance source values are in metres and are retained without scaling.
   * @param jsonString
   * @param options
   */
  public static importFromSuunto(jsonString: string, options?: ActivityParsingOptions): Promise<EventInterface> {
    return EventImporterSuuntoJSON.getFromJSONString(jsonString, options);
  }

  /**
   * Restores an event from Sports Lib's versioned native or historical JSON format.
   *
   * Applicable explicit stats are preserved except terrain summaries excluded for Diving activities.
   * Native JSON restores tagged nonfinite stats and keeps missing pace summaries absent until regeneration.
   * Historical JSON skips null or nonfinite scalar summaries and hydrates eligible missing pace, swim-pace,
   * and grade-adjusted-pace summaries from compatible speed on the event, its activities and their laps.
   * Stream null gaps retain their original meaning.
   *
   * @param json Sports Lib's native or historical event representation.
   * @returns The restored event with canonical stat keys and summary presence appropriate to its format.
   */
  public static importFromJSON(json: EventJSONInterface, options?: ActivityParsingOptions): EventInterface {
    return EventImporterJSON.getEventFromJSON(json, options);
  }

  /**
   * Parses and returns first-class routes using GPX format.
   * @param gpxString
   * @param domParser custom DOMParser (case of NodeJs usage)
   * @param options
   */
  public static importRoutesFromGPX(
    gpxString: string,
    domParser?: any,
    options?: RouteParsingOptions
  ): Promise<RouteFileInterface> {
    return RouteImporterGPX.getFromString(gpxString, domParser, options);
  }

  /**
   * Parses and returns first-class routes using FIT course format.
   * Recognized sport/sub-sport pairs restore specific route sports; other pairs retain the parent sport.
   * @param arrayBuffer
   * @param options
   */
  public static importRoutesFromFit(
    arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>,
    options?: RouteParsingOptions
  ): Promise<RouteFileInterface> {
    return RouteImporterFIT.getFromArrayBuffer(arrayBuffer, options);
  }

  /**
   * Parses and returns first-class routes using native format (SportsLib exported format).
   * Skips legacy null/non-finite scalar summaries. When no valid file summary remains,
   * restores it using the existing child-route aggregation; geometry validation is unchanged.
   * @param json RouteFileJSONInterface
   */
  public static importRoutesFromJSON(json: RouteFileJSONInterface): RouteFileInterface {
    return RouteImporterJSON.getRouteFileFromJSON(json);
  }

  /**
   * Exports first-class routes using GPX 1.1 route format, with metadata in schema order.
   * @param routeFile
   */
  public static exportRoutesToGPX(routeFile: RouteFileInterface): Promise<string> {
    return RouteExporterGPX.getAsString(routeFile);
  }

  /**
   * Exports a single first-class route as a FIT course file.
   * Preserves supported specific route sports through standard FIT sport/sub-sport pairs.
   * @param routeFile
   */
  public static exportRoutesToFit(routeFile: RouteFileInterface): Promise<ArrayBuffer> {
    return RouteExporterFIT.getAsArrayBuffer(routeFile);
  }

  /**
   * Converts a GPX route file to a FIT course file.
   * @param gpxString
   * @param domParser custom DOMParser (case of NodeJs usage)
   * @param options
   */
  public static async convertRoutesFromGPXToFit(
    gpxString: string,
    domParser?: any,
    options?: RouteParsingOptions
  ): Promise<ArrayBuffer> {
    return this.exportRoutesToFit(await this.importRoutesFromGPX(gpxString, domParser, options));
  }

  /**
   * Converts a FIT course file to a GPX route file.
   * @param arrayBuffer
   * @param options
   */
  public static async convertRoutesFromFitToGPX(
    arrayBuffer: ArrayBuffer | Buffer<ArrayBuffer>,
    options?: RouteParsingOptions
  ): Promise<string> {
    return this.exportRoutesToGPX(await this.importRoutesFromFit(arrayBuffer, options));
  }
}
