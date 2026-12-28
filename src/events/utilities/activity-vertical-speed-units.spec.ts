import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { DataVerticalSpeedAvg, DataVerticalSpeedAvgFeetPerSecond } from '../../data/data.vertical-speed-avg';
import { ActivityUtilities } from './activity.utilities';

const units = [
  ['feet per second', 3.28084], ['meters per minute', 60], ['feet per minute', 196.85],
  ['meters per hour', 3600], ['feet per hour', 11811.024], ['kilometers per hour', 3.6], ['miles per hour', 2.237]
] as const;

const averageTypes = units.map(([suffix]) => `Average vertical speed in ${suffix}`);
const newActivity = () => new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Test'));
const hydrate = (activity: Activity) => ActivityUtilities['generateMissingUnitStatsForActivity'](activity, null);

it('takes one average snapshot for base units and reads the held average for each of the seven conversions', () => {
  const activity = newActivity(), average = new DataVerticalSpeedAvg(10), base = new DataVerticalSpeed(99);
  activity.addStat(average);
  activity.addStat(base);
  const values = [-0, 1, -2, 3, -4, 5, -6, 7];
  const trace: [operation: string, type: string, value?: number][] = [];

  const tracked = (type: string) => type === DataVerticalSpeed.type || type === DataVerticalSpeedAvg.type ||
    type.startsWith('Vertical speed in ') || type.startsWith('Average vertical speed in ');

  const get = activity.getStat.bind(activity), add = activity.addStat.bind(activity);

  const lookup = jest.spyOn(activity, 'getStat').mockImplementation(type => {
    if (tracked(type)) trace.push(['lookup', type]);

    return get(type);
  });

  const write = jest.spyOn(activity, 'addStat').mockImplementation(stat => {
    const type = stat.getType();

    if (tracked(type)) trace.push(['write', type, Number(stat.getValue())]);
    add(stat);
  });

  let reads = 0;

  const read = jest.spyOn(average, 'getValue').mockImplementation(() => {
    const value = values[reads++];
    trace.push(['value', DataVerticalSpeedAvg.type, value]);

    return value;
  });

  try {
    hydrate(activity);
    const expected: typeof trace = [['lookup', DataVerticalSpeedAvg.type], ['value', DataVerticalSpeedAvg.type, -0], ['lookup', DataVerticalSpeed.type]];

    for (const [suffix] of units) {
      const type = `Vertical speed in ${suffix}`;
      expected.push(['lookup', type], ['write', type, -0]);
    }

    for (const [index, [suffix, factor]] of units.entries()) {
      const type = `Average vertical speed in ${suffix}`, value = values[index + 1];
      expected.push(['lookup', type], ['value', DataVerticalSpeedAvg.type, value], ['write', type, value * factor]);
    }

    expect(trace).toEqual(expected);
    expect(get(DataVerticalSpeed.type)).toBe(base);
  } finally {
    lookup.mockRestore();
    write.mockRestore();
    read.mockRestore();
  }
});

it('retains the supplied-zero average unit and only reads the average for missing units', () => {
  const activity = newActivity(), average = new DataVerticalSpeedAvg(2), supplied = new DataVerticalSpeedAvgFeetPerSecond(0);
  activity.addStat(average);
  activity.addStat(supplied);
  const read = jest.spyOn(average, 'getValue');
  hydrate(activity);
  expect(activity.getStat(supplied.getType())).toBe(supplied);
  expect(read).toHaveBeenCalledTimes(7);
});

it('checks all seven destinations without an average source', () => {
  const activity = newActivity();
  const lookup = jest.spyOn(activity, 'getStat');
  hydrate(activity);
  expect(lookup.mock.calls.map(([type]) => type).filter(type => type.startsWith('Average vertical speed in '))).toEqual(averageTypes);
  expect(averageTypes.some(type => activity.getStats().has(type))).toBe(false);
});

it('reads only the base snapshot on repeated hydration and preserves existing unit identities', () => {
  const activity = newActivity(), average = new DataVerticalSpeedAvg(2);
  activity.addStat(average);
  hydrate(activity);
  const previous = averageTypes.map(type => activity.getStat(type));
  const read = jest.spyOn(average, 'getValue');
  average.setValue(9);
  hydrate(activity);
  expect(read).toHaveBeenCalledTimes(1);
  averageTypes.forEach((type, index) => expect(activity.getStat(type)).toBe(previous[index]));
});
