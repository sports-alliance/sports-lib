import type { EventJSONOptions } from './event-json-options';
import { SerializableClassInterface } from '../serializable/serializable.class.interface';
import { StatsClassInterface } from '../stats/stats.class.interface';
import { ActivityInterface } from '../activities/activity.interface';
import { DurationClassInterface } from '../duration/duration.class.interface';
import { EventJSONInterface } from './event.json.interface';
import { IDClassInterface } from '../id/id.class.interface';
import { PrivacyClassInterface } from '../privacy/privacy.class.interface';
import { FileType } from './adapters/file-type.enum';
import { DataPowerCurve } from '../data/data.power-curve';

/**
 * A parsed activity file. An event can contain one activity or a multi-sport collection of
 * activities, together with event-level summary metrics.
 */
export interface EventInterface
  extends
    StatsClassInterface,
    DurationClassInterface,
    PrivacyClassInterface,
    SerializableClassInterface,
    IDClassInterface {
  name: string;
  srcFileType: FileType;
  description?: string;
  isMerge: boolean;
  powerCurve?: DataPowerCurve;

  addActivity(activity: ActivityInterface): void;

  addActivities(activities: ActivityInterface[]): void;

  removeActivity(activity: ActivityInterface): void;

  /** Optional stale aggregate state on built-in events. */
  hasStaleCalculations?(): boolean;

  getActivities(): ActivityInterface[];

  getActivityTypesAsArray(): string[];

  getActivityTypesAsString(): string;

  getDeviceNamesAsString(): string;

  clearActivities(): void;

  getFirstActivity(): ActivityInterface;

  getLastActivity(): ActivityInterface;

  isMultiSport(): boolean;

  toJSON(options?: EventJSONOptions): EventJSONInterface;
}
