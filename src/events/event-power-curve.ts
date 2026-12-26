import type { EventInterface } from './event.interface';
import { DataPowerCurve, type DataPowerCurvePoint } from '../data/data.power-curve';
import type { DataInterface } from '../data/data.interface';
import { isGeneratedStat } from '../stats/generated-stat-ownership';
import { captureCurveValue, matchesCurveValue } from '../stats/stat-value';
import { journalWeakMap, sharedWeakMap } from '../streams/recording-edits';

interface GeneratedCurveMirror {
  readonly curve: DataPowerCurve;
  readonly witness: ReturnType<typeof captureCurveValue>;
}

const generatedMirrors = sharedWeakMap<EventInterface, GeneratedCurveMirror>('event-generated-curve-mirror');

/** Curve stats retain their canonical type across the two module formats. */
export function isPowerCurveStat(stat: DataInterface<unknown> | void): stat is DataPowerCurve {
  return !!stat && stat.getType() === DataPowerCurve.type;
}

/** Shared generated curve stats already establish ownership. A separate
 * generated property carries its own witness, independently of the stat. */
export function isGeneratedEventPowerCurve(event: EventInterface): boolean {
  const curve = event.powerCurve;

  if (!curve) return false;

  if (curve === event.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)) return isGeneratedStat(event, DataPowerCurve.type);

  const prior = generatedMirrors.get(event);

  return !!prior && prior.curve === curve && matchesCurveValue(curve, prior.witness);
}

export function setGeneratedEventPowerCurve(event: EventInterface, curve?: DataPowerCurve): void {
  journalWeakMap(generatedMirrors, event);
  event.powerCurve = curve;

  if (curve && curve !== event.getStat<DataPowerCurvePoint[]>(DataPowerCurve.type)) {
    generatedMirrors.set(event, { curve, witness: captureCurveValue(curve) });
  } else generatedMirrors.delete(event);
}
