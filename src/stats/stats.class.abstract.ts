import { StatsClassInterface } from './stats.class.interface';
import { IDClass } from '../id/id.abstract.class';
import { DataDistance } from '../data/data.distance';
import { DataInterface, DefaultDataValue } from '../data/data.interface';
import { forgetGeneratedStat, recordStatWrite } from './generated-stat-ownership';

export abstract class StatsClassAbstract extends IDClass implements StatsClassInterface {
  public stats = new Map<string, DataInterface>(); // this could just be an array

  /** The retained distance summary, including zero, when available. */
  getDistance(): DataDistance | undefined {
    // SAFETY: Distance is the canonical key shared by the registered distance metric and its display variants.
    return this.stats.get(DataDistance.type) as DataDistance | undefined;
  }

  getStat<TValue = DefaultDataValue>(statType: string): DataInterface<TValue> | void {
    return this.stats.get(statType) as DataInterface<TValue> | void;
  }

  getStats<TValue = DefaultDataValue>(): Map<string, DataInterface<TValue>> {
    return this.stats as unknown as Map<string, DataInterface<TValue>>;
  }

  getStatsAsArray<TValue = DefaultDataValue>(): DataInterface<TValue>[] {
    return Array.from(this.stats.values()) as unknown as DataInterface<TValue>[];
  }

  removeStat(statType: string) {
    forgetGeneratedStat(this, statType);
    this.stats.delete(statType);
  }

  clearStats() {
    forgetGeneratedStat(this);
    this.stats.clear();
  }

  setDistance(distance: DataDistance) {
    this.writeStat(DataDistance.type, distance);
  }

  addStat(stat: DataInterface<unknown>) {
    this.writeStat(stat.getType(), stat);
  }

  /** @internal @hidden */
  protected writeStat(type: string, stat: DataInterface<unknown>): void {
    recordStatWrite(this, type, stat, this.stats.get(type));
    // SAFETY: The canonical stat map retains metric objects; getStats<T> supplies their caller-selected value type.
    this.stats.set(type, stat as DataInterface);
  }
}
