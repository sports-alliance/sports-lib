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

function deviceLog(rows: SuuntoJSONRecord[]) {
  return JSON.stringify({ DeviceLog: { Device: { Name: 'Synthetic', Info: { HW: '1', SW: '1' } },
    Header: { DateTime: time(0), Duration: 120, SpeedZones: { Zone5LowerLimit: 3 } },
    Windows: [{ Window: { Type: 'Activity', ActivityId: 3, Duration: 120, Speed: [{ Avg: 3 }] } }],
    Samples: [{ TimeISO8601: time(0), Events: [{ Activity: { ActivityType: 3 } }] }, ...rows,
      { TimeISO8601: time(120000), Events: [{ Lap: { Type: 'Stop' } }] }] } });
}

function source(sensor: 'speed' | 'hr' | 'both', varying: boolean) {
  const rows: SuuntoJSONRecord[] = [];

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

  return deviceLog(rows);
}

function measurement(activity: ActivityInterface, type: string) {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native measurement');
  const timing = streamMeasurementTiming(activity, stream);

  return { samples: stream.getSamples().map(({ time, value, validity }) => [time, value, validity]),
    represented: timing.intervals.reduce((duration, interval) => duration + interval.end - interval.start, 0),
    omissions: stream.getNativeTimingEvidence()?.omittedMeasurements?.flatMap(group => group.times) ?? [] };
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

it.each([['Speed', 'Speed'], ['HR', 'Heart Rate']])('preserves %s omissions and scores across complementary packet layouts', async (field, type) => {
  function packets(layout: 'together' | 'split' | 'slow-companion') {
    const rows: SuuntoJSONRecord[] = [];

    for (let index = 0; index < 120; index++) {
      const timestamp = time(index * 1000), power = { Power: 100 }, temperature = { Temperature: 290 };
      const target = index % 2 === 0 ? { [field]: field === 'Speed' ? 3 : index % 4 ? 1.5 : 3.2 } : {};

      if (layout === 'together') rows.push({ TimeISO8601: timestamp, ...power, ...target, ...temperature });
      else {
        rows.push({ TimeISO8601: timestamp, ...power, ...target });

        if (layout === 'split' || index % 2 === 0) rows.push({ TimeISO8601: timestamp, ...temperature });
      }
    }

    return deviceLog(rows);
  }

  const original = (await EventImporterSuuntoJSON.getFromJSONString(packets('together'), options())).getFirstActivity();
  const expected = { measurement: measurement(original, type), scores: scores(original) };
  expect(expected.measurement.omissions).toEqual(Array.from({ length: 60 }, (_, index) => (index * 2 + 1) * 1000));

  for (const layout of ['split', 'slow-companion'] as const) {
    for (const selected of [false, true]) {
      const activity = (await EventImporterSuuntoJSON.getFromJSONString(packets(layout), options(selected))).getFirstActivity();
      const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options(true));

      for (const candidate of [activity, reopened]) {
        expect(measurement(candidate, type)).toEqual(expected.measurement);
        expect(scores(candidate)).toEqual(expected.scores);
      }
    }
  }
});

it.each([['Speed', 'Speed'], ['HR', 'Heart Rate']])('keeps %s support and scores when unrelated invalid companions are added', async (field, type) => {
  function packets(layout: 'original' | 'attached' | 'split', temperature: number | string | null = null) {
    const rows: SuuntoJSONRecord[] = [];

    const put = (timestamp: number, fields: SuuntoJSONRecord) => {
      const packet: SuuntoJSONRecord = { TimeISO8601: time(timestamp), ...fields };

      if (layout === 'attached') packet.Temperature = temperature;
      rows.push(packet);

      if (layout === 'split') rows.push({ TimeISO8601: time(timestamp), Temperature: temperature });
    };

    for (let index = 0; index < 120; index++) {
      const elapsed = index * 1000, offset = field === 'Speed' ? 200 : index % 2 === 0 ? 100 : 350;
      const cadence: SuuntoJSONRecord = { Cadence: 1.55 };

      if (field === 'Speed') cadence.Speed = 3;
      put(elapsed, cadence);
      put(elapsed + offset, { HR: index % 2 === 0 ? 1.5 : 3.2, EHPE: 4 });
    }

    return deviceLog(rows);
  }

  const original = (await EventImporterSuuntoJSON.getFromJSONString(packets('original'), options())).getFirstActivity();
  const expected = { measurement: measurement(original, type), scores: scores(original) };
  expect(expected.measurement.omissions).toEqual([]);

  for (const temperature of [null, 'bad', 0]) for (const layout of ['attached', 'split'] as const) {
    for (const selected of [false, true]) {
      const activity = (await EventImporterSuuntoJSON.getFromJSONString(packets(layout, temperature), options(selected))).getFirstActivity();
      const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options(true));

      for (const candidate of [activity, reopened]) {
        expect(measurement(candidate, type)).toEqual(expected.measurement);
        expect(scores(candidate)).toEqual(expected.scores);
      }
    }
  }
});
