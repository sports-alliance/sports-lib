import * as fs from 'fs';
import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import * as path from 'path';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { EventImporterFIT } from './fit-importer';
import { FITActivityReader } from './fit-activity-reader';
import { DataPaceAvg } from '../../../../data/data.pace-avg';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataDistance } from '../../../../data/data.distance';
import { isGeneratedStat } from '../../../../stats/generated-stat-ownership';
import { EventImporterJSON } from '../json/importer.json';
import { convertSpeedToPace } from '../../../utilities/helpers';

describe('EventImporterFIT lap boundaries', () => {

  it('should recover valid lap boundaries when lap timestamps point to the activity start', async () => {
    const fitFilePath = path.join(__dirname, '../../../../../samples/fit/laps-issue.fit');
    const fileContent = fs.readFileSync(fitFilePath);
    const arrayBuffer = fileContent.buffer.slice(
      fileContent.byteOffset,
      fileContent.byteOffset + fileContent.byteLength
    );

    const options = new ActivityParsingOptions({ generateUnitStreams: false });
    const event = await EventImporterFIT.getFromArrayBuffer(arrayBuffer, options, 'laps-issue.fit');
    const activity = event.getFirstActivity();
    const laps = activity.getLaps();

    expect(laps).toHaveLength(3);

    expect(laps.map(lap => lap.startDate.toISOString())).toEqual([
      '2025-11-02T08:30:37.000Z',
      '2025-11-02T12:52:18.000Z',
      '2025-11-02T12:57:42.000Z'
    ]);

    expect(laps.map(lap => lap.endDate.toISOString())).toEqual([
      '2025-11-02T12:52:17.000Z',
      '2025-11-02T12:57:41.000Z',
      '2025-11-02T14:34:56.000Z'
    ]);

    expect(laps.every(lap => lap.endDate > lap.startDate)).toBe(true);
    expect(laps[0].endDate <= laps[1].startDate).toBe(true);
    expect(laps[1].endDate <= laps[2].startDate).toBe(true);

    laps.forEach(lap => {
      const averageSpeed = lap.getStat(DataSpeedAvg.type)?.getValue();
      const averagePace = lap.getStat(DataPaceAvg.type)?.getValue();
      expect(typeof averageSpeed).toBe('number');
      expect(averagePace).toBeCloseTo(convertSpeedToPace(averageSpeed as number), 10);
    });
  });

  it('should recover inverted session bounds from timer duration when records are missing', () => {
    const options = new ActivityParsingOptions({ generateUnitStreams: false });

    const activity = FITActivityReader['getActivityFromSessionObject'](
      EventImporterFIT,
      {
        start_time: new Date('2015-10-08T10:19:07.000Z'),
        timestamp: new Date('2015-10-08T10:11:03.000Z'),
        total_timer_time: 3115.3,
        sport: 'running',
        laps: []
      },
      {
        records: [],
        events: [
          { timestamp: new Date('2015-10-08T10:11:03.000Z'), event: 'timer', event_type: 'stop' },
          { timestamp: new Date('2015-10-08T10:19:07.000Z'), event: 'timer', event_type: 'start' }
        ],
        file_ids: []
      },
      options,
      0
    );

    expect(activity.startDate.toISOString()).toBe('2015-10-08T10:19:07.000Z');
    expect(activity.endDate.toISOString()).toBe('2015-10-08T11:11:02.300Z');
    expect(activity.endDate > activity.startDate).toBe(true);
  });

  it('should recover inverted lap bounds from the containing activity', () => {
    const options = new ActivityParsingOptions({ generateUnitStreams: false });

    const activity = FITActivityReader['getActivityFromSessionObject'](
      EventImporterFIT,
      {
        start_time: new Date('2017-07-15T12:52:14.000Z'),
        timestamp: new Date('2017-07-15T22:30:51.000Z'),
        total_elapsed_time: 34717,
        total_timer_time: 34717,
        sport: 'running',
        laps: []
      },
      {
        records: [
          { timestamp: new Date('2017-07-15T12:52:14.000Z') },
          { timestamp: new Date('2017-07-15T17:30:57.000Z') }
        ],
        events: [],
        file_ids: []
      },
      options,
      0
    );

    const lap = FITActivityReader['getLapFromSessionLapObject'](
      EventImporterFIT,
      {
        timestamp: new Date('2017-07-15T17:30:57.000Z'),
        start_time: new Date('2017-07-15T21:17:07.000Z'),
        lap_trigger: 'manual'
      },
      activity,
      0,
      options
    );

    expect(lap.startDate.toISOString()).toBe('2017-07-15T12:52:14.000Z');
    expect(lap.endDate.toISOString()).toBe('2017-07-15T17:30:57.000Z');
    expect(lap.endDate > lap.startDate).toBe(true);
    expect(() => lap.toJSON(activity)).not.toThrow();
  });
});

it.each([
  [undefined, undefined, undefined, false], [3500, undefined, 9, true],
  [3500, 0, 0, false], [3500, 1234, 12.34, false], [undefined, 0, 0, false]
] as const)('preserves FIT lap distance authority (counter %s, reported %s)', async (origin, reported, expected, generated) => {
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
  const field = (number: number, value: number, baseType = B.Uint32) => ({ number, value, baseType, size: baseType === B.Uint32 ? 4 : baseType === B.Uint16 ? 2 : 1 });
  const encoder = new FitEncoder();
  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 23, B.Uint16)]);

  for (let i = 0; i <= 8; i++) encoder.writeMessage(20, [field(253, start + i), field(3, 110 + i, B.Uint8),
    ...(origin === undefined ? [] : [field(5, origin + i * 225)])], 1);

  encoder.writeMessage(19, [field(253, start + 6), field(2, start + 2), field(7, 4000), field(8, 4000), field(15, 134, B.Uint8),
    ...(reported === undefined ? [] : [field(9, reported)])], 2);
  encoder.writeMessage(18, [field(253, start + 8), field(2, start), field(7, 8000), field(8, 8000), field(5, 2, B.Enum), field(9, 2800)], 3);
  const options = new ActivityParsingOptions({ generateUnitStreams: false });
  const event = await EventImporterFIT.getFromArrayBuffer(new Uint8Array(encoder.close()).buffer, options);
  const full = event.getFirstActivity(), wire = full.toJSON();
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: [DataHeartRate.type] } }));

  if (!full.clone) throw new Error('Expected native activity');

  for (const activity of [full, full.clone(), EventImporterJSON.getActivityFromJSON(wire), selected, EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    const lap = activity.getLaps()[0];

    expect(lap.getStat(DataDistance.type)?.getValue()).toBe(expected);
    expect(isGeneratedStat(lap, DataDistance.type)).toBe(generated);
    expect(activity.getStat(DataDistance.type)?.getValue()).toBe(28);
    expect(isGeneratedStat(activity, DataDistance.type)).toBe(false);
  }
});


it('dispatches concurrent FIT activity and lap processing through each public importer subclass', async () => {
  const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));

  const field = (number: number, value: number, baseType = B.Uint8) => ({ number, value, baseType,
    size: baseType === B.Uint32 ? 4 : baseType === B.Uint16 ? 2 : 1 });

  const encoder = new FitEncoder();
  encoder.writeMessage(0, [field(0, 4, B.Enum), field(1, 1, B.Uint16), field(4, start, B.Uint32)]);

  for (const [index, bpm] of [121, 139].entries()) {
    encoder.writeMessage(20, [field(253, start + index, B.Uint32), field(3, bpm), field(7, 251 + index, B.Uint16)], 1);
  }

  encoder.writeMessage(19, [field(254, 0, B.Uint16), field(253, start + 3, B.Uint32), field(2, start, B.Uint32),
    field(7, 3000, B.Uint32), field(8, 3000, B.Uint32)], 2);
  encoder.writeMessage(18, [field(254, 0, B.Uint16), field(253, start + 3, B.Uint32), field(2, start, B.Uint32),
    field(5, 2, B.Enum), field(7, 3000, B.Uint32), field(8, 3000, B.Uint32), field(25, 0, B.Uint16), field(26, 1, B.Uint16)], 3);
  const bytes = encoder.close(), calls: string[] = [];

  const subclass = (label: string, watts: number) => class extends EventImporterFIT {
    static override getCreatorFromFitDataObject(...args: Parameters<typeof EventImporterFIT.getCreatorFromFitDataObject>) {
      calls.push(label + ':creator');
      const creator = super.getCreatorFromFitDataObject(...args);
      creator.name = label;

      return creator;
    }

    static override getStatsFromObject(...args: Parameters<typeof EventImporterFIT.getStatsFromObject>) {
      calls.push(label + (args[2] ? ':lap' : ':activity'));

      return [...super.getStatsFromObject(...args), new DataPowerAvg(watts + (args[2] ? 1 : 0))];
    }
  };

  const left = subclass('Left', 181), right = subclass('Right', 193);
  const results = await Promise.all([left, EventImporterFIT, right, left].map(importer => importer.getFromArrayBuffer(Buffer.from(bytes))));

  for (const [index, expected] of [[0, 181], [2, 193], [3, 181]]) {
    const activity = results[index].getFirstActivity();

    expect(activity.creator.name).toBe(index === 2 ? 'Right' : 'Left');
    expect(activity.getStat(DataPowerAvg.type)?.getValue()).toBe(expected);
    expect(activity.getLaps()[0].getStat(DataPowerAvg.type)?.getValue()).toBe(expected + 1);
  }

  for (const event of results) {
    const activity = event.getFirstActivity();

    expect(activity.getLaps()).toHaveLength(1);
    expect(activity.getStreamData(DataHeartRate.type).filter(value => value !== null).slice(0, 2)).toEqual([121, 139]);
  }

  expect(results[1].getFirstActivity().getStat(DataPowerAvg.type)?.getValue()).not.toBe(181);
  expect(calls.sort()).toEqual(['Left:activity', 'Left:activity', 'Left:creator', 'Left:creator', 'Left:lap', 'Left:lap', 'Right:activity', 'Right:creator', 'Right:lap']);
});
