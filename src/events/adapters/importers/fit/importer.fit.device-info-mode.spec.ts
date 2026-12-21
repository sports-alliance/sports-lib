import * as fs from 'fs';
import * as path from 'path';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { Device } from '../../../../activities/devices/device';
import { DeviceInterface } from '../../../../activities/devices/device.interface';
import { EventImporterFIT } from './fit-importer';
import { FITActivityReader } from './fit-activity-reader';

const signatureWithoutTimestamp = (device: DeviceInterface): string => {
  return JSON.stringify([
    device.type,
    device.name,
    device.index,
    device.batteryStatus,
    device.batteryLevel,
    device.batteryVoltage,
    device.manufacturer,
    device.serialNumber,
    device.product,
    device.swInfo,
    device.hwInfo,
    device.antDeviceNumber,
    device.antTransmissionType,
    device.antNetwork,
    device.sourceType,
    device.antId,
    device.cumOperatingTime
  ]);
};

describe('EventImporterFIT Device Info Mode', () => {
  const fitFilePath = path.join(__dirname, '../../../../specs/fixtures/rides/fit/garmin-device-info-spam.fit');

  it('should keep raw behavior and compact timestamp-only device_info repeats in changes mode', async () => {
    const fileContent = fs.readFileSync(fitFilePath);
    const arrayBuffer = fileContent.buffer.slice(
      fileContent.byteOffset,
      fileContent.byteOffset + fileContent.byteLength
    );

    const rawOptions = new ActivityParsingOptions({ generateUnitStreams: false, deviceInfoMode: 'raw' });
    const changesOptions = new ActivityParsingOptions({ generateUnitStreams: false, deviceInfoMode: 'changes' });

    const [rawEvent, changesEvent] = await Promise.all([
      EventImporterFIT.getFromArrayBuffer(arrayBuffer, rawOptions, 'Raw Device Infos'),
      EventImporterFIT.getFromArrayBuffer(arrayBuffer, changesOptions, 'Compacted Device Infos')
    ]);

    const rawDevices = rawEvent.getFirstActivity().creator.devices;
    const changesDevices = changesEvent.getFirstActivity().creator.devices;

    expect(rawDevices.length).toBeGreaterThan(4000);
    expect(changesDevices.length).toBeLessThan(rawDevices.length / 10);

    let maxContiguousRun = 1;
    let currentRun = 1;
    for (let i = 1; i < changesDevices.length; i++) {
      const previousSignature = signatureWithoutTimestamp(changesDevices[i - 1]);
      const currentSignature = signatureWithoutTimestamp(changesDevices[i]);

      if (previousSignature === currentSignature) {
        currentRun++;
        const previousTimestamp = changesDevices[i - 1].timestamp?.toISOString();
        const currentTimestamp = changesDevices[i].timestamp?.toISOString();
        expect(previousTimestamp).not.toEqual(currentTimestamp);
      } else {
        currentRun = 1;
      }

      if (currentRun > maxContiguousRun) {
        maxContiguousRun = currentRun;
      }
    }

    expect(maxContiguousRun).toBeLessThanOrEqual(2);
  });

  it('should keep first and last item for each device run in original order', () => {
    const createDevice = (type: string, name: string, index: number, timestamp: string): DeviceInterface => {
      const device = new Device(type);
      device.name = name;
      device.index = index;
      device.timestamp = new Date(timestamp);
      return device;
    };

    const devices: DeviceInterface[] = [
      createDevice('fitness equipment', 'Tacx', 4, '2024-01-01T10:00:00.000Z'),
      createDevice('fitness equipment', 'Tacx', 4, '2024-01-01T10:00:01.000Z'),
      createDevice('fitness equipment', 'Tacx', 4, '2024-01-01T10:00:02.000Z'),
      createDevice('bike computer', 'Edge', 0, '2024-01-01T10:00:03.000Z'),
      createDevice('fitness equipment', 'Tacx', 4, '2024-01-01T10:00:04.000Z'),
      createDevice('fitness equipment', 'Tacx', 4, '2024-01-01T10:00:05.000Z'),
      createDevice('heart rate', 'HRM', 1, '2024-01-01T10:00:06.000Z')
    ];

    const compacted = FITActivityReader['compactDeviceInfosByRuns'](devices);

    expect(compacted.map(device => device.timestamp?.toISOString())).toEqual([
      '2024-01-01T10:00:00.000Z',
      '2024-01-01T10:00:03.000Z',
      '2024-01-01T10:00:05.000Z',
      '2024-01-01T10:00:06.000Z'
    ]);
  });

  it.each<Partial<DeviceInterface>>([
    { batteryStatus: 'low' },
    { batteryLevel: 50 },
    { batteryVoltage: 2.5 },
    { cumOperatingTime: 123 },
    { serialNumber: 'replacement-sensor' },
    { antDeviceNumber: 456 },
    { sourceType: 'bluetooth' }
  ])('should preserve interleaved state changes and index reuse: %j', changedState => {
    const devices: DeviceInterface[] = [];
    for (let second = 0; second < 6; second++) {
      const device = new Device('fitness_equipment');
      device.index = 4;
      device.timestamp = new Date(second * 1000);
      if (second === 2 || second === 3) Object.assign(device, changedState);
      const other = new Device('heart_rate');
      other.index = 5;
      other.timestamp = new Date(second * 1000);
      devices.push(device, other);
    }
    const originalJSON = devices.map(device => device.toJSON());

    const compacted = FITActivityReader['compactDeviceInfosByRuns'](devices);

    expect(compacted).toEqual([0, 1, 2, 4, 6, 8, 10, 11].map(index => devices[index]));
    expect(devices.map(device => device.toJSON())).toEqual(originalJSON);
  });

  it('should keep untimestamped creator device_info without using it for timed calculations', () => {
    const untimestampedCreator = {
      device_index: 'creator',
      source_type: 'local',
      manufacturer: 'garmin',
      product: 3570
    };
    const untimestampedAccessory = {
      device_index: 1,
      source_type: 'antplus',
      manufacturer: 'garmin',
      product: 1208
    };
    const timedAccessory = {
      ...untimestampedAccessory,
      timestamp: '2024-01-01T10:30:00.000Z'
    };
    const outOfRangeDevice = {
      ...untimestampedAccessory,
      timestamp: '2024-01-02T10:30:00.000Z'
    };

    const selection = FITActivityReader['selectActivityDeviceInfos'](
      [untimestampedCreator, untimestampedAccessory, timedAccessory, outOfRangeDevice],
      new Date('2024-01-01T10:00:00.000Z'),
      new Date('2024-01-01T11:00:00.000Z')
    );

    expect(selection.activityDeviceInfos).toEqual([untimestampedCreator, timedAccessory]);
    expect(selection.timedActivityDeviceInfos).toEqual([timedAccessory]);
  });
});
