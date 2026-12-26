import { DataDistance } from '../data/data.distance';
import { DataInterface, DefaultDataValue } from '../data/data.interface';

/**
 * Contract implemented by models that expose typed summary metrics keyed by canonical data type.
 */
export interface StatsClassInterface {
  /** The retained distance summary, or undefined when no eligible total is available. Zero is a valid total. */
  getDistance(): DataDistance | undefined;

  getStat<TValue = DefaultDataValue>(statType: string): DataInterface<TValue> | void;

  getStats<TValue = DefaultDataValue>(): Map<string, DataInterface<TValue>>;

  getStatsAsArray<TValue = DefaultDataValue>(): DataInterface<TValue>[];

  removeStat(statType: string): void;

  clearStats(): void;

  setDistance(distance: DataDistance): void;

  addStat(stat: DataInterface<unknown>): void;
}
