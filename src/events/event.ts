import { retireWithdrawnSummaryDependents } from '../activities/activity-movement-families';
import { nativeStatMetadata } from '../stats/native-stat-metadata';
import { copySerializableMetadata } from '../activities/activity-metadata';
import { generatedStatTypes } from '../stats/generated-stat-ownership';
import { NATIVE_JSON_VERSION } from '../streams/recording-json';
import type { EventJSONOptions } from './event-json-options';
import { StatsUtilities } from '../stats/stats.utilities';
import { isGeneratedEventPowerCurve, isPowerCurveStat } from './event-power-curve';
import { EventInterface } from './event.interface';
import { ActivityInterface } from '../activities/activity.interface';
import { DurationClassAbstract } from '../duration/duration.class.abstract';
import { EventJSONInterface } from './event.json.interface';
import { Privacy } from '../privacy/privacy.class.interface';
import { ActivityTypes, ActivityTypesHelper } from '../activities/activity.types';
import { DataActivityTypes } from '../data/data.activity-types';
import { DataDeviceNames } from '../data/data.device-names';
import { ActivityJSONInterface } from '../activities/activity.json.interface';
import { FileType } from './adapters/file-type.enum';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import type { DataInterface } from '../data/data.interface';
import { setEventMembership, hasStaleEventCalculations, isActivityEditPending } from '../activities/activity-editing';
import { membershipSnapshot, EditJournal } from '../streams/recording-edits';
import { eventObservationEvidenceToJSON } from './utilities/measurement-aggregation';
import { adoptObservationOverlaps, hasRetainedObservationOverlaps } from './utilities/event-observation-overlap';

/** @internal @hidden */
export const eventActivitySnapshot = Symbol.for('@sports-alliance/sports-lib/event-activity-snapshot');

export class Event extends DurationClassAbstract implements EventInterface {
  public name: string;
  public srcFileType: FileType;
  public description?: string;
  public privacy: Privacy = Privacy.Private;
  public isMerge: boolean;
  public powerCurve?: DataPowerCurve;

  private activities: ActivityInterface[] = [];

  constructor(
    name: string,
    startDate: Date,
    endDate: Date,
    srcFileType: FileType,
    privacy?: Privacy,
    description?: string,
    isMerge = false
  ) {
    super(startDate, endDate);
    this.name = name;
    this.srcFileType = srcFileType;
    if (privacy) {
      this.privacy = privacy;
    }
    if (description) {
      this.description = description;
    }
    this.isMerge = isMerge;
  }

  addActivity(activity: ActivityInterface) {
    this.activities.push(activity);
    setEventMembership(activity, this, true);
    adoptObservationOverlaps(this, activity);
  }

  addActivities(activities: ActivityInterface[]): void {
    activities.forEach(activity => this.addActivity(activity));
  }

  clearActivities(): void {
    this.activities.forEach(activity => setEventMembership(activity, this, false));
    this.activities = [];
  }

  removeActivity(activityToRemove: ActivityInterface) {
    this.activities = this.activities.filter(activity => {
      const id = activityToRemove.getID();

      if (activityToRemove !== activity && (id === null || id !== activity.getID())) return true;
      setEventMembership(activity, this, false);

      return false;
    });
  }

  override addStat(stat: DataInterface<unknown>): void {
    if (isPowerCurveStat(stat) && this.powerCurve && this.powerCurve === this.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)) {
      this.powerCurve = stat;
    }

    super.addStat(stat);
  }

  override removeStat(type: string): void {
    retireWithdrawnSummaryDependents(this, type, 'event');

    if (type === DataPowerCurve.type && this.powerCurve === this.getStat<DataPowerCurvePoint[]>(type)) this.powerCurve = undefined;
    super.removeStat(type);
  }

  override clearStats(): void {
    this.removeStat(DataPowerCurve.type);
    super.clearStats();
  }

  /** Whether a child activity edit invalidated the generated aggregate. */
  hasStaleCalculations(): boolean {
    return hasStaleEventCalculations(this);
  }

  /** @internal @hidden */
  [membershipSnapshot](journal: EditJournal): void {
    journal.capture(this.activities);
  }

  /** @internal @hidden */
  [eventActivitySnapshot](): ActivityInterface[] {
    return this.activities.slice().sort((left, right) => +left.startDate - +right.startDate);
  }

  getActivities(): ActivityInterface[] {
    this.sortActivities(); // PErhaps move on adding ? Lets check performance
    return this.activities;
  }

  getFirstActivity(): ActivityInterface {
    return this.getActivities().reduce((activityA: ActivityInterface, activityB: ActivityInterface) => {
      return activityA.startDate < activityB.startDate ? activityA : activityB;
    });
  }

  getLastActivity(): ActivityInterface {
    return this.getActivities().reduce((activityA: ActivityInterface, activityB: ActivityInterface) => {
      return activityA.startDate < activityB.startDate ? activityB : activityA;
    });
  }

  getActivityTypesAsArray(): string[] {
    const activityTypesStat = <DataActivityTypes>this.getStat(DataActivityTypes.type);
    if (!activityTypesStat) {
      throw new Error(`Event with id ${this.getID()} has no activity types`);
    }
    return activityTypesStat.getValue();
  }

  getActivityTypesAsString(): string {
    const activityTypesStat = <DataActivityTypes>this.getStat(DataActivityTypes.type);
    if (!activityTypesStat) {
      throw new Error(`Event with id ${this.getID()} has no activity types`);
    }

    const values = activityTypesStat.getValue();
    return activityTypesStat.getValue().length > 1
      ? `${this.getUniqueStringWithMultiplier(
          activityTypesStat
            .getValue()
            .map((activityType: string) => ActivityTypes[<keyof typeof ActivityTypes>activityType])
        )}`
      : ActivityTypesHelper.resolveActivityType(values[0] ?? activityTypesStat.getDisplayValue()) ||
          (values[0] ?? activityTypesStat.getDisplayValue());
  }

  getDeviceNamesAsString(): string {
    const deviceNamesStat = <DataDeviceNames>this.getStat(DataDeviceNames.type);
    if (!deviceNamesStat) {
      throw new Error(`Event with id ${this.getID()} has no device names`);
    }
    return `${this.getUniqueStringWithMultiplier(deviceNamesStat.getValue())}`;
  }

  private sortActivities() {
    this.activities.sort((activityA: ActivityInterface, activityB: ActivityInterface) => {
      return +activityA.startDate - +activityB.startDate;
    });
  }

  private getUniqueStringWithMultiplier(arrayOfStrings: string[]) {
    const uniqueObject = arrayOfStrings.reduce((uniqueObj: any, type) => {
      if (!uniqueObj[type]) {
        uniqueObj[type] = 1;
      } else {
        uniqueObj[type] += 1;
      }
      return uniqueObj;
    }, {});
    return Object.keys(uniqueObject)
      .reduce((uniqueArray: any[], key) => {
        if (uniqueObject[key] === 1) {
          uniqueArray.push(key);
        } else {
          uniqueArray.push(uniqueObject[key] + 'x ' + key);
        }
        return uniqueArray;
      }, [])
      .join(', ');
  }

  isMultiSport(): boolean {
    return !this.isMerge && this.getActivities().length > 1;
  }

  /** Full-precision event JSON by default; explicit legacy format preserves the historical consumer payload. */
  toJSON(options?: EventJSONOptions): EventJSONInterface {
    if (this.activities.some(isActivityEditPending)) throw new Error('Cannot serialize during an unfinished coordinated edit');
    const serializedStats = StatsUtilities.serializeStats(this.stats);
    const stats = options?.format === 'legacy' ? serializedStats : copySerializableMetadata(serializedStats);

    const json: EventJSONInterface = {
      name: this.name,
      srcFileType: this.srcFileType,
      description: this.description || null,
      privacy: this.privacy,
      startDate: this.startDate.getTime(),
      endDate: this.endDate.getTime(),
      stats: stats,
      powerCurve: this.powerCurve ? copySerializableMetadata(this.powerCurve.toJSON()) : null,
      isMerge: this.isMerge,
      activities: this.getActivities().reduce((activities: ActivityJSONInterface[], activity: ActivityInterface, activityIndex: number) => {
        const warn = options?.format === 'legacy' ? options.onWarning : undefined;
        let activityOptions = options;

        if (warn) activityOptions = { ...options, onWarning: warning => warn({ ...warning, activityIndex }) };
        const jsonActivity = activity.toJSON(activityOptions);
        activities.push(jsonActivity);
        return activities;
      }, [])
    };

    if (options?.format === 'legacy' && options.onWarning && (generatedStatTypes(this).length || isGeneratedEventPowerCurve(this) || hasRetainedObservationOverlaps(this) || this.hasStaleCalculations())) options.onWarning({ loss: 'calculation-evidence' });

    if (options?.format !== 'legacy') {
      json.schemaVersion = NATIVE_JSON_VERSION;
      Object.assign(json, nativeStatMetadata(this, stats));

      if (this.hasStaleCalculations()) json.staleCalculations = true;
      const observationOverlaps = eventObservationEvidenceToJSON(this);

      if (observationOverlaps) json.observationOverlaps = observationOverlaps;

      if (this.powerCurve && this.powerCurve === this.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)) json.powerCurveShared = true;
      else if (isGeneratedEventPowerCurve(this)) json.powerCurveGenerated = true;
      const id = this.getID();

      if (id !== null) json.id = id;
    }

    return json;
  }
}
