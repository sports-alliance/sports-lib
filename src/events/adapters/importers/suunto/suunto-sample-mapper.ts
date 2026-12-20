import { DataAbsolutePressure } from '../../../../data/data.absolute-pressure';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataBatteryCharge } from '../../../../data/data.battery-charge';
import { DataBatteryCurrent } from '../../../../data/data.battery-current';
import { DataBatteryVoltage } from '../../../../data/data.battery-voltage';
import { DataCadence } from '../../../../data/data.cadence';
import { DataContactTimeToFlightTimeRatio, DataRunningFlightTime } from '../../../../data/data.running-dynamics';
import { DataDepth } from '../../../../data/data.depth';
import { DataDistance } from '../../../../data/data.distance';
import { DataEHPE } from '../../../../data/data.ehpe';
import { DataEVPE } from '../../../../data/data.evpe';
import { DataEstimatedSustainableDistance } from '../../../../data/data.estimated-sustainable-distance';
import { DataGPSAltitude } from '../../../../data/data.altitude-gps';
import { DataGroundContactTime } from '../../../../data/data.ground-contact-time';
import { DataGroundContactTimeBalanceLeft } from '../../../../data/data-ground-contact-time-balance-left';
import { DataGroundContactTimeBalanceRight } from '../../../../data/data-ground-contact-time-balance-right';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { DataNumberOfSatellites } from '../../../../data/data.number-of-satellites';
import { DataPower } from '../../../../data/data.power';
import { DataSatellite5BestSNR } from '../../../../data/data.satellite-5-best-snr';
import { DataSeaLevelPressure } from '../../../../data/data.sea-level-pressure';
import { DataSpeed } from '../../../../data/data.speed';
import { DataStamina } from '../../../../data/data.stamina';
import { DataTemperature } from '../../../../data/data.temperature';
import { DataVerticalOscillation } from '../../../../data/data.vertical-oscillation';
import { DataVerticalSpeed } from '../../../../data/data.vertical-speed';

import { isNumber } from '../../../utilities/helpers';

/** Values supplied in a DeviceLog JSON record, including unmapped sensor payload. */
export type SuuntoJSONValue = string | number | boolean | null | SuuntoJSONValue[] | SuuntoJSONRecord;

export interface SuuntoJSONRecord {
  [key: string]: SuuntoJSONValue;
}

export const SuuntoSampleMapper: {
  dataType: string;
  sampleField: string;
  convertSampleValue(value: number): number;
  isSampleValueValid?(value: SuuntoJSONValue): boolean;
}[] = [
  {
    dataType: DataLatitudeDegrees.type,
    sampleField: 'Latitude',
    convertSampleValue: (value: number) => Number(value * (180 / Math.PI))
  },
  {
    dataType: DataLongitudeDegrees.type,
    sampleField: 'Longitude',
    convertSampleValue: (value: number) => Number(value * (180 / Math.PI))
  },
  {
    dataType: DataHeartRate.type,
    sampleField: 'HR',
    convertSampleValue: (value: number) => Number(value * 60)
  },
  {
    dataType: DataDistance.type,
    sampleField: 'Distance',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataAbsolutePressure.type,
    sampleField: 'AbsPressure',
    convertSampleValue: (value: number) => Number(value / 100)
  },
  {
    dataType: DataSeaLevelPressure.type,
    sampleField: 'SeaLevelPressure',
    convertSampleValue: (value: number) => Number(value / 100)
  },
  {
    dataType: DataGPSAltitude.type,
    sampleField: 'GPSAltitude',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataAltitude.type,
    sampleField: 'Altitude',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataCadence.type,
    sampleField: 'Cadence',
    convertSampleValue: (value: number) => Number(value * 60)
  },
  {
    dataType: DataPower.type,
    sampleField: 'Power',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataSpeed.type,
    sampleField: 'Speed',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataTemperature.type,
    sampleField: 'Temperature',
    convertSampleValue: (value: number) => Number(value - 273.15)
  },
  {
    dataType: DataVerticalSpeed.type,
    sampleField: 'VerticalSpeed',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataEHPE.type,
    sampleField: 'EHPE',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataEVPE.type,
    sampleField: 'EVPE',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataNumberOfSatellites.type,
    sampleField: 'NumberOfSatellites',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataSatellite5BestSNR.type,
    sampleField: 'Satellite5BestSNR',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataBatteryCharge.type,
    sampleField: 'BatteryCharge',
    convertSampleValue: (value: number) => Number(value * 100)
  },
  {
    dataType: DataBatteryCurrent.type,
    sampleField: 'BatteryCurrent',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataBatteryVoltage.type,
    sampleField: 'BatteryVoltage',
    convertSampleValue: (value: number) => Number(value)
  },
  {
    dataType: DataStamina.type,
    sampleField: 'Endurance',
    convertSampleValue: (value: number) => Number(value),
    isSampleValueValid: value => isNumber(value) && Number.isFinite(value) && Number(value) >= 0 && Number(value) <= 100
  },
  {
    dataType: DataEstimatedSustainableDistance.type,
    sampleField: 'EnduranceDistance',
    convertSampleValue: (value: number) => Number(value),
    isSampleValueValid: value => isNumber(value) && Number.isFinite(value) && Number(value) >= 0
  },
  {
    dataType: DataVerticalOscillation.type,
    sampleField: 'VerticalOscillation',
    convertSampleValue: (value: number) => Number(value * 1000) // Convert m to mm
  },
  {
    dataType: DataGroundContactTime.type,
    sampleField: 'GroundContactTime',
    convertSampleValue: (value: number) => Number(value * 1000) // Convert s to ms
  },
  {
    dataType: DataGroundContactTimeBalanceLeft.type,
    sampleField: 'LeftGroundContactBalance',
    convertSampleValue: (value: number) => Number(value),
    isSampleValueValid: (value: SuuntoJSONValue) => {
      const numericValue = Number(value);

      return Number.isFinite(numericValue) && numericValue >= 0 && numericValue <= 100;
    }
  },
  {
    dataType: DataGroundContactTimeBalanceRight.type,
    sampleField: 'RightGroundContactBalance',
    convertSampleValue: (value: number) => Number(value),
    isSampleValueValid: (value: SuuntoJSONValue) => {
      const numericValue = Number(value);

      return Number.isFinite(numericValue) && numericValue >= 0 && numericValue <= 100;
    }
  },
  {
    dataType: DataRunningFlightTime.type,
    sampleField: 'FlightTime',
    convertSampleValue: (value: number) => Number(value * 1000), // Convert s to ms
    isSampleValueValid: (value: SuuntoJSONValue) => Number.isFinite(Number(value)) && Number(value) > 0
  },
  {
    dataType: DataContactTimeToFlightTimeRatio.type,
    sampleField: 'ContactTimeRatio',
    convertSampleValue: (value: number) => Number(value),
    isSampleValueValid: (value: SuuntoJSONValue) => Number.isFinite(Number(value)) && Number(value) > 0
  },
  {
    dataType: DataDepth.type,
    sampleField: 'Depth',
    convertSampleValue: (value: number) => Number(value)
  }
];
