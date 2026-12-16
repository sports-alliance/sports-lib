import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataAltitude } from '../../../../data/data.altitude';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataCadence } from '../../../../data/data.cadence';
import { DataDistance } from '../../../../data/data.distance';
import { DataSpeed } from '../../../../data/data.speed';
import { DataPace } from '../../../../data/data.pace';
import { DataPower } from '../../../../data/data.power';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { convertSpeedToPace } from '../../../utilities/helpers';
import { findChildNode, findChildNodeValue } from './utils.tcx';
import { SampleInfo } from '../sample-info.interface';
import { findTCXAltitude, findTCXDirectCadence, findTCXRunCadence, findTCXSpeed } from './tcx.compatibility';

interface TCXSampleInfo extends SampleInfo {
  corosDirectSpeed?: boolean;
}

const cadence = {
  dataType: DataCadence.type,
  getSampleValue: (point: Element) => findTCXDirectCadence(point) ?? findTCXRunCadence(point)
};

const heartRate = {
  dataType: DataHeartRate.type,
  getSampleValue: (point: Element) => {
    const heartRateChildNode = findChildNode(point.childNodes, 'HeartRateBpm');
    return heartRateChildNode ? findChildNodeValue(heartRateChildNode.childNodes, 'Value') : null;
  }
};

export const getTCXSampleMapper = (hasDirectCadence: boolean): {
  dataType: string;
  getSampleValue(trackPointsElement: Element, sampleInfo?: TCXSampleInfo): number | null;
}[] => [
  {
    dataType: DataLatitudeDegrees.type,
    getSampleValue: (trackPointsElement: Element) => {
      const positionChildNode: ChildNode | null = findChildNode(trackPointsElement.childNodes, 'Position');
      if (!positionChildNode) {
        return null;
      }
      return findChildNodeValue(positionChildNode.childNodes, 'LatitudeDegrees');
    }
  },
  {
    dataType: DataLongitudeDegrees.type,
    getSampleValue: (trackPointsElement: Element) => {
      const positionChildNode: ChildNode | null = findChildNode(trackPointsElement.childNodes, 'Position');
      if (!positionChildNode) {
        return null;
      }
      return findChildNodeValue(positionChildNode.childNodes, 'LongitudeDegrees');
    }
  },
  {
    dataType: DataDistance.type,
    getSampleValue: (trackPointsElement: Element) => {
      // TODO(sports-lib): validate TCX distance-field unit assumptions for vendor extensions/exports
      // and keep one canonical base distance stream path.
      return findChildNodeValue(trackPointsElement.childNodes, 'DistanceMeters');
    }
  },
  {
    dataType: DataAltitude.type,
    getSampleValue: (trackPointsElement: Element) => {
      return findTCXAltitude(trackPointsElement);
    }
  },
  // Keep the original serialized order for both direct and extension-only activities.
  ...(hasDirectCadence ? [cadence, heartRate] : [heartRate, cadence]),
  {
    dataType: DataSpeed.type,
    getSampleValue: (trackPointsElement: Element, sampleInfo?: TCXSampleInfo) => {
      return findTCXSpeed(trackPointsElement, sampleInfo?.corosDirectSpeed);
    }
  },
  {
    dataType: DataPace.type,
    getSampleValue: (trackPointsElement: Element, sampleInfo?: TCXSampleInfo) => {
      const speed = findTCXSpeed(trackPointsElement, sampleInfo?.corosDirectSpeed);
      return speed !== null ? convertSpeedToPace(speed) : null;
    }
  },
  {
    dataType: DataPower.type,
    getSampleValue: (trackPointsElement: Element, sampleInfo?: SampleInfo) => {
      const extensions = findChildNode(trackPointsElement.childNodes, 'Extensions');
      const tpx = extensions && findChildNode(extensions.childNodes, /TPX$/gi);
      const field = tpx && findChildNode(tpx.childNodes, /Watts$/);
      const text = field?.firstChild?.nodeValue;
      const watts = typeof text === 'string' && text.trim() !== '' ? Number(text) : null;
      return sampleInfo?.hasPowerMeter && typeof watts === 'number' && Number.isFinite(watts) && watts >= 0
        ? watts : null;
    }
  }
];
