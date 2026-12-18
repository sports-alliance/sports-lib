import {
  COROSAPIEventMetaDataInterface,
  GarminAPIEventMetaDataInterface,
  ServiceNames,
  SuuntoAppEventMetaDataInterface,
  GoogleHealthAPIEventMetaDataInterface,
  WahooAPIEventMetaDataInterface
} from './event-meta-data.interface';
import {
  COROSAPIEventMetaDataJsonInterface,
  GarminAPIEventMetaDataJsonInterface,
  SuuntoAppEventMetaDataJsonInterface,
  GoogleHealthAPIEventMetaDataJsonInterface,
  WahooAPIEventMetaDataJsonInterface
} from './meta-data.json.interface';

export class SuuntoAppEventMetaData implements SuuntoAppEventMetaDataInterface {
  serviceName = ServiceNames.SuuntoApp;

  constructor(
    public serviceWorkoutID: string,
    public serviceUserName: string,
    public date: Date
  ) {}

  toJSON(): SuuntoAppEventMetaDataJsonInterface {
    return {
      serviceWorkoutID: this.serviceWorkoutID,
      serviceName: this.serviceName,
      serviceUserName: this.serviceUserName,
      date: this.date.getTime()
    };
  }
}

export class COROSAPIEventMetaData implements COROSAPIEventMetaDataInterface {
  serviceName = ServiceNames.COROSAPI;

  constructor(
    public serviceWorkoutID: string,
    public serviceOpenId: string,
    public serviceFITFileURI: string,
    public date: Date
  ) {}

  toJSON(): COROSAPIEventMetaDataJsonInterface {
    return {
      serviceWorkoutID: this.serviceWorkoutID,
      serviceName: this.serviceName,
      serviceOpenId: this.serviceOpenId,
      serviceFITFileURI: this.serviceFITFileURI,
      date: this.date.getTime()
    };
  }
}

export class GarminAPIEventMetaData implements GarminAPIEventMetaDataInterface {
  serviceName = ServiceNames.GarminAPI;

  constructor(
    public serviceUserID: string,
    public serviceActivityFileID: string,
    public serviceActivityFileType: 'FIT' | 'TCX' | 'GPX',
    public serviceManual: boolean,
    public serviceStartTimeInSeconds: number,
    public date: Date
  ) {}

  toJSON(): GarminAPIEventMetaDataJsonInterface {
    return {
      serviceUserID: this.serviceUserID,
      serviceName: this.serviceName,
      serviceActivityFileID: this.serviceActivityFileID,
      serviceActivityFileType: this.serviceActivityFileType,
      serviceManual: this.serviceManual,
      serviceStartTimeInSeconds: this.serviceStartTimeInSeconds,
      date: this.date.getTime()
    };
  }
}

export class WahooAPIEventMetaData implements WahooAPIEventMetaDataInterface {
  serviceName = ServiceNames.WahooAPI;

  constructor(
    public serviceWorkoutID: string,
    public serviceWorkoutSummaryID: string,
    public serviceUserID: string,
    public serviceSummaryUpdatedAt: string,
    public date: Date,
    public serviceManual?: boolean,
    public serviceEdited?: boolean,
    public serviceFitnessAppID?: number
  ) {}

  toJSON(): WahooAPIEventMetaDataJsonInterface {
    return {
      serviceWorkoutID: this.serviceWorkoutID,
      serviceWorkoutSummaryID: this.serviceWorkoutSummaryID,
      serviceUserID: this.serviceUserID,
      serviceSummaryUpdatedAt: this.serviceSummaryUpdatedAt,
      serviceManual: this.serviceManual,
      serviceEdited: this.serviceEdited,
      serviceFitnessAppID: this.serviceFitnessAppID,
      serviceName: this.serviceName,
      date: this.date.getTime()
    };
  }
}

/** Google Health import provenance. Keep this metadata private to the account owner. */
export class GoogleHealthAPIEventMetaData implements GoogleHealthAPIEventMetaDataInterface {
  readonly serviceName = ServiceNames.GoogleHealthAPI;

  constructor(
    public serviceWorkoutID: string,
    public serviceUserID: string,
    public date: Date
  ) {}

  /** Serialize only the source identity and import time, without device or credential data. */
  toJSON(): GoogleHealthAPIEventMetaDataJsonInterface {
    return {
      serviceName: this.serviceName,
      serviceWorkoutID: this.serviceWorkoutID,
      serviceUserID: this.serviceUserID,
      date: this.date.getTime()
    };
  }
}
