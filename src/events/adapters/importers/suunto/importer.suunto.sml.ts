import type { EventInterface } from '../../../event.interface';
import { EventImporterSuuntoJSON } from './importer.suunto.json';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';

/** Imports Suunto SML XML and JSON without loading the XML parser until XML is requested. */
export class EventImporterSuuntoSML {
  /** Parses SML XML on demand. Parser-loading and parsing failures reject the returned promise. */
  static async getFromXML(
    contents: string,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT,
    _name = 'New Event'
  ): Promise<EventInterface> {
    const [{ XMLParser }, { normalizeSMLXML }] = await Promise.all([
      import('fast-xml-parser'), import('./suunto-sml-normalization')
    ]);

    const parser = new XMLParser({ tagValueProcessor: (name, value, path) =>
      name === 'Time' && path === 'sml.DeviceLog.Samples.Sample.Time' ? null : value
    });

    const normalized = normalizeSMLXML(parser.parse(contents).sml);

    return EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(normalized.payload), options, normalized.sourceRecords);
  }

  static getFromJSONString(
    jsonString: string,
    options: ActivityParsingOptions = ActivityParsingOptions.DEFAULT
  ): Promise<EventInterface> {
    const json = JSON.parse(jsonString);

    return import('./suunto-sml-normalization').then(({ normalizeSMLJSON }) => {
      const normalized = normalizeSMLJSON(json);

      return EventImporterSuuntoJSON.getFromJSONString(JSON.stringify(normalized.payload), options, normalized.sourceRecords);
    });
  }
}
