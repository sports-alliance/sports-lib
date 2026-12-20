import type { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { EventInterface } from '../../../event.interface';

export { SuuntoSampleMapper, SuuntoSettingsMapper, SuuntoIntensityZonesMapper } from './suunto-source-mappings';

/** Import Suunto DeviceLog JSON with native source observations and leg-owned timing. */
export class EventImporterSuuntoJSON {
  /** Parses JSON asynchronously, retaining original sensor timing and the existing HR source selection. */
  static getFromJSONString(jsonString: string, options?: ActivityParsingOptions): Promise<EventInterface> {
    return import('./importer.suunto.json').then(({ SuuntoJSONImplementation }) =>
      SuuntoJSONImplementation.getFromJSONString(jsonString, options)
    );
  }
}
