import { Creator } from '../creators/creator';
import type { CreatorJSONInterface } from '../creators/creator.json.interface';
import type { CreatorInterface } from '../creators/creator.interface';
import { Device } from './devices/device';
import type { DeviceJsonInterface } from './devices/device.json.interface';
import type { DeviceInterface } from './devices/device.interface';
import { IntensityZones } from '../intensity-zones/intensity-zones';
import type { IntensityZonesJSONInterface } from '../intensity-zones/intensity-zones.json.interface';
import { DynamicDataLoader } from '../data/data.store';
import type { DataJSONInterface } from '../data/data.json.interface';
import type { DataEvent } from '../data/data.event';
import { DataRiderPositionChangeEvent } from '../data/data.rider-position-change-event';
import { RiderPosition } from '../data/data.cycling-position';
import { isTimerEventType, preciseTimerTime, requireTimerOffsetOnClock, retainTimerTime, retainedTimerBoundary } from './timer-event-clock';
import { requireJSONRecord } from '../streams/recording-json';
import type { RecordingWindow } from '../streams/recording-transform';

/** Hydrate independently owned metadata without depending on an import adapter. */
export function creatorFromJSON(json: CreatorJSONInterface, getDevice = deviceFromJSON): CreatorInterface {
  const creator = new Creator(json.name || 'Unknown Device');

  if (json.hwInfo) {
    creator.hwInfo = json.hwInfo;
  }

  if (json.swInfo) {
    creator.swInfo = json.swInfo;
  }

  if (json.serialNumber) {
    creator.serialNumber = json.serialNumber;
  }

  if (json.manufacturer) {
    creator.manufacturer = json.manufacturer;
  }

  if (json.isRecognized) {
    creator.isRecognized = json.isRecognized;
  }

  if (json.productId) {
    creator.productId = json.productId;
  }

  if (json.devices && json.devices.length) {
    json.devices.forEach(jsonDevice => creator.devices.push(getDevice(jsonDevice)));
  }

  return creator;
}

export function deviceFromJSON(json: DeviceJsonInterface): DeviceInterface {
  const device = new Device(json.type);

  if (json.index !== null && json.index !== undefined) {
    device.index = json.index;
  }

  if (json.name !== null && json.name !== undefined) {
    device.name = json.name;
  }

  if (json.batteryStatus !== null && json.batteryStatus !== undefined) {
    device.batteryStatus = json.batteryStatus;
  }

  if (json.batteryLevel !== null && json.batteryLevel !== undefined) {
    device.batteryLevel = json.batteryLevel;
  }

  if (json.batteryVoltage !== null && json.batteryVoltage !== undefined) {
    device.batteryVoltage = json.batteryVoltage;
  }

  if (json.manufacturer !== null && json.manufacturer !== undefined) {
    device.manufacturer = json.manufacturer;
  }

  if (json.serialNumber !== null && json.serialNumber !== undefined) {
    device.serialNumber = json.serialNumber;
  }

  if (json.product !== null && json.product !== undefined) {
    device.product = json.product;
  }

  if (json.swInfo !== null && json.swInfo !== undefined) {
    device.swInfo = json.swInfo;
  }

  if (json.hwInfo !== null && json.hwInfo !== undefined) {
    device.hwInfo = json.hwInfo;
  }

  if (json.antDeviceNumber !== null && json.antDeviceNumber !== undefined) {
    device.antDeviceNumber = json.antDeviceNumber;
  }

  if (json.antTransmissionType !== null && json.antTransmissionType !== undefined) {
    device.antTransmissionType = json.antTransmissionType;
  }

  if (json.antNetwork !== null && json.antNetwork !== undefined) {
    device.antNetwork = json.antNetwork;
  }

  if (json.sourceType !== null && json.sourceType !== undefined) {
    device.sourceType = json.sourceType;
  }

  if (json.antId !== null && json.antId !== undefined) {
    device.antId = json.antId;
  }

  if (json.cumOperatingTime !== null && json.cumOperatingTime !== undefined) {
    device.cumOperatingTime = json.cumOperatingTime;
  }

  if (json.timestamp) {
    device.timestamp = new Date(json.timestamp);
  }

  return device;
}

export function intensityZonesFromJSON(json: IntensityZonesJSONInterface): IntensityZones {
  const zones = new IntensityZones(json.type);
  zones.zone1Duration = json.zone1Duration;
  zones.zone1LowerLimit = json.zone1LowerLimit;
  zones.zone2Duration = json.zone2Duration;
  zones.zone2LowerLimit = json.zone2LowerLimit;
  zones.zone3Duration = json.zone3Duration;
  zones.zone3LowerLimit = json.zone3LowerLimit;
  zones.zone4Duration = json.zone4Duration;
  zones.zone4LowerLimit = json.zone4LowerLimit;
  zones.zone5Duration = json.zone5Duration;
  zones.zone5LowerLimit = json.zone5LowerLimit;
  zones.zone6Duration = json.zone6Duration;
  zones.zone6LowerLimit = json.zone6LowerLimit;
  zones.zone7Duration = json.zone7Duration;
  zones.zone7LowerLimit = json.zone7LowerLimit;

  return zones;
}

export function activityEventFromJSON(json: DataJSONInterface, clock?: RecordingWindow): DataEvent {
  const type = Object.keys(json)[0], value = json[type];

  if (isTimerEventType(type) && value instanceof Object) {
    requireJSONRecord(value);

    if (!('index' in value) || !('recordingTimeMs' in value) || !Number.isFinite(value.index) || !Number.isFinite(value.recordingTimeMs) ||
      'observedBoundary' in value && value.observedBoundary !== true)
      throw new RangeError('Invalid native timer event');

    const seconds = Number(value.index), timeMs = Number(value.recordingTimeMs);
    const observedBoundary = 'observedBoundary' in value && value.observedBoundary === true;

    if (clock) requireTimerOffsetOnClock(seconds, timeMs, clock, observedBoundary ? type : undefined);

    // SAFETY: The registered timer types construct DataEvent instances.
    const event = DynamicDataLoader.getDataInstanceFromDataType(type, seconds) as DataEvent;
    retainTimerTime(event, timeMs, observedBoundary);

    return event;
  }

  // SAFETY: Activity-event metadata is passed through the existing canonical Data registry.
  return DynamicDataLoader.getDataInstanceFromDataType(type, value) as DataEvent;
}

export function activityEventToNativeJSON(event: DataEvent): DataJSONInterface {
  const type = event.getType();
  const timerTime = preciseTimerTime(event);

  if (timerTime !== undefined) {
    const value = { index: event.timestamp, recordingTimeMs: timerTime };

    return { [type]: retainedTimerBoundary(event) ? { ...value, observedBoundary: true } : value };
  }

  if (type === DataRiderPositionChangeEvent.type && 'positionChange' in event) {
    const positionChange = event.positionChange;

    if (positionChange === RiderPosition.SEATED || positionChange === RiderPosition.STANDING || positionChange === RiderPosition.TRANSITION_TO_SEATED || positionChange === RiderPosition.TRANSITION_TO_STANDING)
      return { [type]: { index: event.timestamp, positionChange } };
    throw new RangeError('Invalid native rider position event');
  }

  return event.toJSON();
}

/** Own copies of serializable metadata, including source rows retained during lifecycle operations. */
export function copySerializableMetadata<T>(value: T): T {
  if (Array.isArray(value)) {
    // SAFETY: Array elements in this serializable DTO retain their original types.
    return Array.from(value, item => copySerializableMetadata(item)) as T;
  }

  if (value instanceof Object) {
    // SAFETY: The DTO's keys and recursively copied values preserve its input shape.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copySerializableMetadata(item)])) as T;
  }

  return value;
}
