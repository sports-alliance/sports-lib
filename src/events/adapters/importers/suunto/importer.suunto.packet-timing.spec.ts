import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';
import { isNativeStream } from '../../../../streams/stream-views';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { streamMeasurementTiming } from '../../../utilities/native-terrain-overlap';
import { EventImporterJSON } from '../json/importer.json';
import { EventImporterSuuntoJSON } from './importer.suunto.json';
import type { SuuntoJSONRecord } from './suunto-source-values';

const epoch = Date.UTC(2020, 0, 1);
const time = (ms: number) => new Date(epoch + ms).toISOString();

const options = (selected = false) => new ActivityParsingOptions({ generateUnitStreams: false,
  streams: { includeTypes: selected ? ['Speed', 'Heart Rate', 'Cadence'] : undefined } });

function source(sensor: 'speed' | 'hr' | 'both', varying: boolean) {
  const rows: SuuntoJSONRecord[] = [{ TimeISO8601: time(0), Events: [{ Activity: { ActivityType: 3 } }] }];

  for (let index = 0; index < 120; index++) {
    const elapsed = index * 1000;
    const offset = varying ? [0, 0, 200, 300][index % 4] : 200;
    const speedRow: SuuntoJSONRecord = { TimeISO8601: time(elapsed), Speed: 3, Cadence: 1.5, Distance: index * 3, Power: 150 };
    const hr = 2.5 + index % 4 / 10;

    if (sensor !== 'hr') {
      if (sensor === 'both' && offset === 0) speedRow.HR = hr;
      rows.push(speedRow);
    }

    if (sensor !== 'speed' && (sensor === 'hr' || offset !== 0)) rows.push({ TimeISO8601: time(elapsed + offset), HR: hr });

    if (sensor === 'both') rows.push({ TimeISO8601: time(elapsed + 500), Latitude: 0.1, Longitude: 0.2 + index * 0.0000005 },
      { TimeISO8601: time(elapsed + 700), Temperature: 290, EHPE: 2 });
  }

  rows.sort((a, b) => String(a.TimeISO8601).localeCompare(String(b.TimeISO8601)));
  rows.push({ TimeISO8601: time(120000), Events: [{ Lap: { Type: 'Stop' } }] });

  return JSON.stringify({ DeviceLog: { Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
    Header: { DateTime: time(0), Duration: 120, SpeedZones: { Zone5LowerLimit: 3 } },
    Windows: [{ Window: { Type: 'Activity', ActivityId: 3, Duration: 120, Speed: [{ Avg: 3 }] } }], Samples: rows } });
}

function measurement(activity: ActivityInterface, type: string) {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native measurement');
  const timing = streamMeasurementTiming(activity, stream);

  return { samples: stream.getSamples().map(({ time, value, validity }) => [time, value, validity]),
    represented: timing.intervals.reduce((duration, interval) => duration + interval.end - interval.start, 0) };
}

function scores(activity: ActivityInterface) {
  ActivityUtilities.getTrainingStressScoreEvaluations(activity);
  const pace = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, { thresholdRunningSpeed: 3 }).runningPace;
  const threshold = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, { hrAlgorithm: 'THRESHOLD', lactateThresholdHR: 150 }).hr;
  const banister = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, { hrAlgorithm: 'BANISTER', maxHeartRate: 190, lactateThresholdHR: 160, restingHeartRate: 50 }).hr;

  return [pace?.score, threshold.score, banister.score];
}

it.each([false, true])('preserves independent Suunto sensor support with staggered and sometimes coincident rows (%s)', async varying => {
  const speed = (await EventImporterSuuntoJSON.getFromJSONString(source('speed', varying), options())).getFirstActivity();
  const heart = (await EventImporterSuuntoJSON.getFromJSONString(source('hr', varying), options())).getFirstActivity();
  const expected = [scores(speed)[0], ...scores(heart).slice(1)];
  expect(expected.every(Number.isFinite)).toBe(true);
  expect(expected[0]).toBe(3.3);

  for (const selected of [false, true]) {
    const activity = (await EventImporterSuuntoJSON.getFromJSONString(source('both', varying), options(selected))).getFirstActivity();
    const first = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options(true));
    const reopened = EventImporterJSON.getActivityFromJSON(first.toJSON(), options(true));

    for (const candidate of [activity, first, reopened]) {
      expect(measurement(candidate, 'Speed')).toEqual(measurement(speed, 'Speed'));
      expect(measurement(candidate, 'Heart Rate')).toEqual(measurement(heart, 'Heart Rate'));
      expect(scores(candidate)).toEqual(expected);
      candidate.recalculate!();
      expect(scores(candidate)).toEqual(expected);
    }
  }
});
