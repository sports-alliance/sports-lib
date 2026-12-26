import * as facade from './index';
import { normalizeActivityMetricSemanticsForStats, SportsLib, type TimingValidity } from './index';
import { normalizeTimingValidity, resolveSwimTimingSeconds, TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS } from './duration/timing-validity';
import { ActivityTypes } from './activities/activity.types';
import { DataActivityTypes } from './data/data.activity-types';
import { DataDistance } from './data/data.distance';
import { DataIBI } from './data/data.ibi';
import { DataPowerCurve } from './data/data.power-curve';
import { DataTime } from './data/data.time';
import { FileType } from './events/adapters/file-type.enum';
import { Privacy } from './privacy/privacy.class.interface';
import { DataDuration } from './data/data.duration';
import { DataPaceAvg } from './data/data.pace-avg';
import { DataPower } from './data/data.power';
import { DataSpeedAvg } from './data/data.speed-avg';
import { DataCadenceAvg } from './data/data.cadence-avg';
import { DataStrokeRateAvg } from './data/data.stroke-rate-avg';
import { LapTypes } from './laps/lap.types';

describe('SportsLib', () => {
  it('exports the timing validity API without exposing its internal clock tolerance', () => {
    const timing: TimingValidity = { version: 1, reason: 'exceeds-workout-envelope', timerTime: 15 };

    expect(facade.normalizeTimingValidity).toBe(normalizeTimingValidity);
    expect(facade.resolveSwimTimingSeconds).toBe(resolveSwimTimingSeconds);
    expect(facade.normalizeTimingValidity(timing)).toEqual(timing);
    expect(facade).not.toHaveProperty('TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS');
    expect(TIMER_ELAPSED_ROUNDING_TOLERANCE_SECONDS).toBe(1);
  });

  it('exports opt-in metric normalization for summary-only consumer projections', () => {
    const event = SportsLib.importFromJSON({
      name: 'summary-only-open-water-swim',
      startDate: 0,
      endDate: 3000,
      srcFileType: FileType.FIT,
      description: null,
      isMerge: false,
      privacy: Privacy.Private,
      powerCurve: null,
      stats: {
        [DataActivityTypes.type]: [ActivityTypes.OpenWaterSwimming],
        [DataCadenceAvg.type]: 32
      },
      activities: []
    });

    expect(event.getStat(DataCadenceAvg.type)?.getValue()).toBe(32);

    normalizeActivityMetricSemanticsForStats(event, event.getActivityTypesAsArray());

    expect(event.getStat(DataCadenceAvg.type)).toBeUndefined();
    expect(event.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(32);
  });

  it('should import native JSON events through the public API with activities and power curves intact', () => {
    const eventCurve = new DataPowerCurve([{ duration: new DataDuration(1), power: new DataPower(300) }]).toJSON();
    const activityCurve = new DataPowerCurve([{ duration: new DataDuration(5), power: new DataPower(250) }]).toJSON();

    const event = SportsLib.importFromJSON({
      name: 'native-json',
      startDate: 0,
      endDate: 3000,
      srcFileType: FileType.FIT,
      description: null,
      isMerge: false,
      privacy: Privacy.Private,
      powerCurve: eventCurve,
      stats: {
        [DataActivityTypes.type]: [ActivityTypes.Running]
      },
      activities: [
        {
          name: null,
          startDate: 0,
          endDate: 3000,
          type: ActivityTypes.Running,
          powerMeter: false,
          trainer: false,
          powerCurve: activityCurve,
          stats: {},
          streams: [
            { type: DataTime.type, data: [0, 1, 2, 3] },
            { type: DataDistance.type, data: [0, null, null, 30] },
            { type: DataIBI.type, data: [823, 823, 823] }
          ],
          laps: [
            {
              lapId: 1,
              startDate: 0,
              endDate: 3000,
              startIndex: null,
              endIndex: null,
              type: LapTypes.Manual,
              stats: { [DataSpeedAvg.type]: 4 }
            }
          ],
          creator: { name: 'test', devices: [] },
          intensityZones: [],
          events: []
        }
      ]
    });

    expect(event.getActivities()).toHaveLength(1);
    expect(event.powerCurve?.toJSON()).toEqual(eventCurve);
    expect(event.getStat(DataPowerCurve.type)?.toJSON()).toEqual(eventCurve);

    const activity = event.getFirstActivity();
    expect(activity.hasStreamData(DataTime.type)).toBe(false);
    expect(activity.getStream(DataDistance.type).getData()).toEqual([0, null, null, 30]);
    expect(activity.generateTimeStream([DataIBI.type]).getData(true)).toEqual([1, 2]);
    expect(activity.powerCurve?.toJSON()).toEqual(activityCurve);
    expect(activity.getStat(DataPowerCurve.type)?.toJSON()).toEqual(activityCurve);
    expect(activity.getLaps()[0].getStat(DataPaceAvg.type)?.getValue()).toBe(250);
  });
});
