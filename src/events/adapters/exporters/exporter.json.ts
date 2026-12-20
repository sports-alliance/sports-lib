import type { EventJSONOptions } from '../../event-json-options';
import { EventInterface } from '../../event.interface';
import { EventExporter } from './exporter.interface';
import { EventJSONInterface } from '../../event.json.interface';

export class EventExporterJSON implements EventExporter {
  fileType = 'application/json';
  fileExtension = 'json';

  static export(event: EventInterface, options?: EventJSONOptions): EventJSONInterface {
    return new EventExporterJSON().export(event, options);
  }

  static getAsString(event: EventInterface, options?: EventJSONOptions): Promise<string> {
    return new EventExporterJSON().getAsString(event, options);
  }

  export(event: EventInterface, options?: EventJSONOptions): EventJSONInterface {
    return event.toJSON(options);
  }

  getAsString(event: EventInterface, options?: EventJSONOptions): Promise<string> {
    return new Promise((resolve, _reject) => {
      resolve(JSON.stringify(this.export(event, options)));
    });
  }
}
