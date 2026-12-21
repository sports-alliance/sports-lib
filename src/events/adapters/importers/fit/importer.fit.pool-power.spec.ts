import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import { EventImporterFIT } from './fit-importer';
import { EventImporterJSON } from '../json/importer.json';
import { ActivityParsingOptions, ActivityParsingOptionsInput } from '../../../../activities/activity-parsing-options';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { DataPower } from '../../../../data/data.power';
import { DataPowerNormalized } from '../../../../data/data.power-normalized';
import { DataFTP } from '../../../../data/data.ftp';
import { DataPowerIntensityFactor } from '../../../../data/data.power-intensity-factor';
import { DataDistance } from '../../../../data/data.distance';
import { DataSpeed } from '../../../../data/data.speed';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { isNativeStream, isInternalStream } from '../../../../streams/stream-views';

const field = (number: number, value: number, baseType = B.Uint8) => ({
  number,
  value,
  baseType,
  size: baseType === B.Uint32 ? 4 : baseType === B.Uint16 ? 2 : 1
});
const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));

type Observation = { second: number; power?: number; hr?: number; cadence?: number; speed?: number };

async function pool(
  records: Observation[],
  options: {
    laps?: number;
    lengthCadence?: number;
    lengthSpeeds?: readonly number[];
    lengthHeartRates?: readonly number[];
    lengthTimers?: readonly number[];
    pauseStart?: number;
    sessions?: number;
    overlap?: boolean;
    truncateLengths?: boolean;
    ftp?: number;
    imported?: number;
    paused?: boolean;
    normalizedPower?: number;
    parse?: ActivityParsingOptionsInput;
  } = {}
) {
  const encoder = new FitEncoder(),
    laps = options.laps ?? 2;
  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);
  for (const record of records)
    encoder.writeMessage(
      20,
      [
        field(253, start + record.second, B.Uint32),
        ...(record.power === undefined ? [] : [field(7, record.power, B.Uint16)]),
        ...(record.hr === undefined ? [] : [field(3, record.hr)]),
        ...(record.cadence === undefined ? [] : [field(4, record.cadence)]),
        ...(record.speed === undefined ? [] : [field(6, record.speed, B.Uint16)])
      ],
      1
    );
  if (options.paused)
    for (const [second, type] of [
      [0, 0],
      [options.pauseStart ?? 40, 1],
      [(options.pauseStart ?? 40) + 20, 0],
      [120, 4]
    ]) {
      encoder.writeMessage(21, [field(253, start + second, B.Uint32), field(0, 0, B.Enum), field(1, type, B.Enum)], 5);
    }
  for (let session = 0; session < (options.sessions ?? 1); session++) {
    const from = start + (options.overlap ? 0 : session * 120);
    for (let lap = 0; lap < laps; lap++) {
      const seconds = 120 / laps,
        duration = options.truncateLengths ? seconds - 20 : seconds;

      const timer = options.lengthTimers?.[lap] ?? duration;
      encoder.writeMessage(
        101,
        [
          field(254, session * laps + lap, B.Uint16),
          field(253, from + lap * seconds + duration, B.Uint32),
          field(2, from + lap * seconds, B.Uint32),
          field(3, duration * 1000, B.Uint32),
          field(4, timer * 1000, B.Uint32),
          field(6, options.lengthSpeeds?.[lap] ?? 1000, B.Uint16),
          ...(options.lengthCadence === undefined ? [] : [field(9, options.lengthCadence)]),
          field(12, 1, B.Enum)
        ],
        2
      );
      encoder.writeMessage(
        19,
        [
          field(254, session * laps + lap, B.Uint16),
          field(253, from + (lap + 1) * seconds, B.Uint32),
          field(2, from + lap * seconds, B.Uint32),
          field(7, seconds * 1000, B.Uint32),
          field(8, options.lengthTimers ? timer * 1000 : seconds * 1000, B.Uint32),
          field(9, 2500, B.Uint32),
          ...(options.lengthHeartRates ? [field(15, options.lengthHeartRates[lap])] : []),
          field(32, 1, B.Uint16),
          field(35, session * laps + lap, B.Uint16)
        ],
        3
      );
    }
    encoder.writeMessage(
      18,
      [
        field(254, session, B.Uint16),
        field(253, from + 120, B.Uint32),
        field(2, from, B.Uint32),
        field(5, 5, B.Enum),
        field(6, 17, B.Enum),
        field(7, 120000, B.Uint32),
        field(8, options.lengthTimers ? options.lengthTimers.reduce((sum, timer) => sum + timer, 0) * 1000 : options.paused ? 100000 : 120000, B.Uint32),
        field(9, laps * 2500, B.Uint32),
        field(25, session * laps, B.Uint16),
        field(26, laps, B.Uint16),
        field(44, 2500, B.Uint16),
        ...(options.ftp === undefined ? [] : [field(45, options.ftp, B.Uint16)]),
        ...(options.normalizedPower === undefined ? [] : [field(34, options.normalizedPower, B.Uint16)]),
        ...(options.imported === undefined ? [] : [field(35, options.imported * 10, B.Uint16)])
      ],
      4
    );
  }
  const bytes = encoder.close();
  return EventImporterFIT.getFromArrayBuffer(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new ActivityParsingOptions({ generateUnitStreams: false, ...options.parse })
  );
}

describe('FIT recorded pool power', () => {
  it.each([1, 2])(
    'preserves observations and gaps with %s lap(s), including after JSON and regeneration',
    async laps => {
      const activity = (
        await pool(
          [
            { second: 5, power: 120 },
            { second: 8, power: 0 },
            { second: 10, hr: 100 },
            { second: 65, power: 180 },
            { second: 70, power: 65535 },
            { second: 120, power: 90 }
          ],
          { laps }
        )
      ).getFirstActivity();
      for (const candidate of [
        activity,
        EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())))
      ]) {
        for (let repeat = 0; repeat < 2; repeat++) {
          const power = candidate.getStreamData(DataPower.type);
          expect(power[5]).toBe(120);
          expect(power[8]).toBe(0);
          expect(power[10]).toBeNull();
          expect(power[65]).toBe(180);
          expect(power[70]).toBeNull();
          expect(power[120]).toBe(90);
          expect(power.filter(value => typeof value === 'number')).toHaveLength(4);
          expect(candidate.getStat(DataPowerNormalized.type)).toBeUndefined();
          ActivityUtilities.generateMissingStreamsAndStatsForActivity(candidate);
        }
      }
    }
  );

  it('retains explicit length support separately from recorded sensor timestamps', async () => {
    const activity = (await pool([{ second: 50, power: 120 }, { second: 119, power: 180 }],
      { truncateLengths: true })).getFirstActivity();

    const speed = activity.getStream(DataSpeed.type), power = activity.getStream(DataPower.type);

    if (!isNativeStream(speed) || !isNativeStream(power)) throw new Error('Expected native pool streams');
    expect(speed.getSamples().map(({ time, origin, evidence }) => [time, origin, evidence?.interval])).toEqual([
      [0, 'calculated', { direction: 'starting', durationMs: 40000 }],
      [60000, 'calculated', { direction: 'starting', durationMs: 40000 }]
    ]);
    expect(power.getSamples().map(({ time, value, origin }) => [time, value, origin])).toEqual([
      [50000, 120, 'recorded'], [119000, 180, 'recorded']
    ]);
    expect(speed.getData()[50]).toBeNull();
    expect(speed.getData()[119]).toBeNull();
  });

  it.each([1, 2])('retains recorded cadence, length estimates and selective occupancy with %s lap(s)', async laps => {
    const observations = [{ second: 5, cadence: 80 }, { second: 65, cadence: 90 }, { second: 119, power: 180, hr: 120 }];
    const options = { laps, lengthCadence: 45, truncateLengths: true };
    const full = (await pool(observations, options)).getFirstActivity();
    const selected = (await pool(observations, { ...options, parse: { streams: { includeTypes: [DataStrokeRate.type] } } })).getFirstActivity();
    const stroke = full.getStream(DataStrokeRate.type), selectedStroke = selected.getStream(DataStrokeRate.type);

    if (!isNativeStream(stroke) || !isNativeStream(selectedStroke)) throw new Error('Expected native pool stroke rate');
    expect(stroke.getSamples().filter(sample => sample.origin === 'recorded').map(({ time, value }) => [time, value])).toEqual([[5000, 80], [65000, 90]]);

    if (laps === 2) {
      expect(stroke.getSamples().filter(sample => sample.origin === 'calculated').map(({ time, value }) => [time, value])).toEqual([[0, 45], [60000, 45]]);
      expect(stroke.getData()[5]).toBe(45);
    } else expect(stroke.getData()[5]).toBe(80);

    for (let repeat = 0; repeat < 3; repeat++) {
      expect(stroke.getSamples()).toEqual(selectedStroke.getSamples());
      expect(stroke.getNativeTimingEvidence()).toEqual(selectedStroke.getNativeTimingEvidence());
      expect(stroke.getData()).toEqual(selectedStroke.getData());
      expect(stroke.getData()[119]).toBeNull();
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(full);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(selected);
    }
  });

  it('does not extend length-derived streams to independent power timestamps', async () => {
    const activity = (
      await pool(
        [
          { second: 50, power: 120 },
          { second: 119, power: 180 }
        ],
        { truncateLengths: true }
      )
    ).getFirstActivity();
    const control = (await pool([], { truncateLengths: true })).getFirstActivity();
    for (const candidate of [
      activity,
      EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())))
    ]) {
      for (let repeat = 0; repeat < 2; repeat++) {
        for (const type of [DataDistance.type, DataSpeed.type]) {
          expect(candidate.getStreamData(type)).toEqual(control.getStreamData(type));
        }
        ActivityUtilities.generateMissingStreamsAndStatsForActivity(candidate);
      }
    }
  });

  it('assigns a shared session boundary only to the starting leg and keeps the terminal sample', async () => {
    const activities = (
      await pool(
        [
          { second: -1, power: 999 },
          { second: 20, power: 100 },
          { second: 120, power: 200 },
          { second: 220, power: 300 },
          { second: 240, power: 400 },
          { second: 241, power: 999 }
        ],
        { sessions: 2 }
      )
    ).getActivities();
    expect(activities[0].getStream(DataPower.type).getData(true, true)).toEqual([100]);
    expect(activities[1].getStream(DataPower.type).getData(true, true)).toEqual([200, 300, 400]);
  });

  it('does not assign power across overlapping session interiors', async () => {
    const activities = (await pool([{ second: 20, power: 100 }], { sessions: 2, overlap: true })).getActivities();
    expect(activities.every(activity => !activity.hasStreamData(DataPower.type))).toBe(true);
  });

  it('coalesces complementary records and retains the last explicit power value', async () => {
    const activity = (
      await pool([
        { second: 5, power: 120 },
        { second: 5, hr: 100 },
        { second: 5, power: 0 }
      ])
    ).getFirstActivity();
    expect(activity.getStream(DataPower.type).getData(true, true)).toEqual([0]);
    expect(activity.getStreamData(DataHeartRate.type)[5]).toBe(100);
  });

  it.each([undefined, 0, 42.5])('preserves power metrics and imported scores without calculating swim power TSS, imported=%s', async imported => {
    const records = Array.from({ length: 121 }, (_, second) => ({ second, power: 200 }));
    const uncalibrated = (await pool(records, { imported })).getFirstActivity();
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(uncalibrated).automatic).toMatchObject(
      imported === undefined ? { method: null, score: null } : { method: 'IMPORTED', score: imported }
    );
    const calibrated = (await pool(records, { imported, ftp: 200 })).getFirstActivity();
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(ActivityUtilities.getTrainingStressScoreEvaluations(calibrated).automatic).toMatchObject(
        imported === undefined ? { method: null, score: null } : { method: 'IMPORTED', score: imported }
      );
      expect(calibrated.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
      expect(calibrated.getStat(DataFTP.type)?.getValue()).toBe(200);
      expect(calibrated.getStat(DataPowerIntensityFactor.type)?.getValue()).toBe(1);
      expect(calibrated.getStream(DataPower.type).getData(true, true)).toEqual(Array(121).fill(200));
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(calibrated);
    }
  });

  it('honors the selected stream allowlist', async () => {
    const records = [{ second: 5, power: 120, hr: 100 }];
    const activity = (
      await pool(records, { parse: { streams: { includeTypes: [DataHeartRate.type] } } })
    ).getFirstActivity();
    expect(activity.hasStreamData(DataPower.type)).toBe(false);
    const powerOnly = (
      await pool(records, { parse: { streams: { includeTypes: [DataPower.type] } } })
    ).getFirstActivity();
    expect(powerOnly.getAllStreams().map(stream => stream.type)).toEqual([DataPower.type]);
    expect(powerOnly.getStreamData(DataPower.type)[5]).toBe(120);
  });

  it('retains paused power as recorded while excluding it from calculated NP and disabling swim power TSS', async () => {
    const records = Array.from({ length: 121 }, (_, second) => ({
      second,
      power: second >= 40 && second < 60 ? 900 : 200
    }));
    const activity = (await pool(records, { paused: true, ftp: 200 })).getFirstActivity();
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(activity.getStreamData(DataPower.type)[50]).toBe(900);
      expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(200);
      expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({
        method: null,
        score: null
      });
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    }
  });

  it('keeps device NP authoritative when recorded power is sparse', async () => {
    const activity = (await pool([{ second: 10, power: 200 }], { normalizedPower: 220, ftp: 200 })).getFirstActivity();
    expect(activity.getStat(DataPowerNormalized.type)?.getValue()).toBe(220);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({
      method: null,
      score: null
    });
  });

  it.each([0, undefined, 65535])(
    'does not invent positive power from zero/absent/invalid readings: %s',
    async power => {
      const activity = (
        await pool(
          Array.from({ length: 121 }, (_, second) => ({ second, power, hr: 100 })),
          { ftp: 200 }
        )
      ).getFirstActivity();
      if (power === 0) {
        expect(activity.getStream(DataPower.type).getData(true, true)).toEqual(Array(121).fill(0));
        expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic).toMatchObject({
          method: null,
          score: null
        });
      } else {
        expect(activity.hasStreamData(DataPower.type)).toBe(false);
        expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).automatic.score).toBeNull();
      }
    }
  );
});

it('does not fill calculated length streams across explicit timer pauses', async () => {
  for (const includeTypes of [undefined, [DataSpeed.type]]) {
    const activity = (await pool([], { paused: true, truncateLengths: true, parse: { streams: { includeTypes } } })).getFirstActivity();
    const speed = activity.getStream(DataSpeed.type);

    if (!isInternalStream(speed)) throw new Error('Expected native pool speed');
    expect(speed.getNativeTimingEvidence()?.discontinuities).toEqual([{ start: 40000, end: 60000 }]);

    for (const fill of ['previous', 'linear'] as const) {
      expect(speed.getSampledData({ resolution: 1000, fill, start: 41000, end: 60000 }).every(value => value === null)).toBe(true);
    }
  }
});

it('retains generated pool stream order when a recorded sensor is merged into a length metric', async () => {
  const options = { laps: 2, lengthCadence: 45, truncateLengths: true };
  const estimated = (await pool([], options)).getFirstActivity();
  const mixed = (await pool([{ second: 5, cadence: 80 }, { second: 65, cadence: 90 }], options)).getFirstActivity();
  expect(mixed.getAllStreams().map(stream => stream.type)).toEqual(estimated.getAllStreams().map(stream => stream.type));
});

it.each([undefined, 3000, 65535])('preserves generated length speed at a tied FIT record (%s raw speed)', async speed => {
  for (const includeTypes of [undefined, [DataSpeed.type]]) {
    const a = (await pool(speed === undefined ? [] : [{ second: 0, speed }], { truncateLengths: true, lengthSpeeds: [1000, 2000],
      parse: { streams: { includeTypes }, tss: { overrides: { thresholdSwimSpeed: 2 } } } })).getFirstActivity();

    const stream = a.getStream(DataSpeed.type);

    if (!isNativeStream(stream)) throw new Error('Expected native pool speed');
    expect(stream.getSamples().filter(sample => sample.origin === 'calculated').map(sample => sample.evidence?.interval?.durationMs)).toEqual([40000, 40000]);
    expect(stream.getSamples().filter(sample => sample.origin === 'recorded')).toHaveLength(speed === undefined ? 0 : 1);
    expect(a.getStat('Average Speed')?.getValue()).toBe(1.5);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(a).automatic).toMatchObject({ method: 'SWIM_PACE', score: 1.4 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(reopened);
    expect(reopened.getStat('Average Speed')?.getValue()).toBe(1.5);
    expect(ActivityUtilities.evaluateTrainingStressScoreWithSwimThreshold(reopened, 2).automatic).toMatchObject({ method: 'SWIM_PACE', score: 1.4 });
  }
});

it.each([20, 40, undefined])('reconciles independent length timers with located pause at %s without deducting it twice', async pauseStart => {
  for (const includeTypes of [undefined, [DataSpeed.type, DataHeartRate.type]]) {
    const a = (await pool([], { paused: pauseStart !== undefined, pauseStart, lengthTimers: [40, 60], lengthSpeeds: [1000, 2000], lengthHeartRates: [120, 160],
      parse: { streams: { includeTypes }, tss: { overrides: { thresholdSwimSpeed: 2, lactateThresholdHR: 160 } } } })).getFirstActivity();

    const speed = a.getStream(DataSpeed.type), heart = a.getStream(DataHeartRate.type);

    if (!isNativeStream(speed) || !isNativeStream(heart)) throw new Error('Expected native length intervals');
    const expected = [pauseStart === undefined ? 40000 : 60000, 60000];

    for (const stream of [speed, heart]) expect(stream.getSamples().map(sample => sample.evidence?.interval?.durationMs)).toEqual(expected);
    expect(a.getStat('Average Speed')?.getValue()).toBe(1.6);
    expect(a.getStat('Average Heart Rate')?.getValue()).toBe(144);
    const evaluation = ActivityUtilities.getTrainingStressScoreEvaluations(a);

    expect(evaluation.automatic).toMatchObject({ method: 'SWIM_PACE', score: 1.4 });
    expect(evaluation.hr).toMatchObject({ method: 'HR', score: 2.1 });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(reopened);
    expect(reopened.getStat('Average Speed')?.getValue()).toBe(1.6);
    expect(reopened.getStat('Average Heart Rate')?.getValue()).toBe(144);
  }
});
