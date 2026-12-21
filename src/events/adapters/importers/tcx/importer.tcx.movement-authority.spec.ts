import { DataPace } from '../../../../data/data.pace';
import { DOMParser } from '@xmldom/xmldom';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { Activity } from '../../../../activities/activity';
import { DataActiveLap } from '../../../../data/data-active-lap';
import { DataSWOLF25m } from '../../../../data/data.swolf-25m';
import { DataSWOLF50m } from '../../../../data/data.swolf-50m';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { Stream } from '../../../../streams/stream';
import { DataDistance } from '../../../../data/data.distance';
import { DataGNSSDistance } from '../../../../data/data.gnss-distance';
import { DataMovingTime } from '../../../../data/data.moving-time';
import { DataSpeed } from '../../../../data/data.speed';
import { DataSpeedAvg } from '../../../../data/data.speed-avg';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { isGeneratedStat } from '../../../../stats/generated-stat-ownership';
import { isNativeStream } from '../../../../streams/stream-views';
import { nativeSpeedRecording, nativeSpeedSummary } from '../../../utilities/native-speed';
import { EventImporterJSON } from '../json/importer.json';
import { EventImporterTCX } from './importer.tcx';

const start = Date.UTC(2026, 0, 1);
const time = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const point = (seconds: number, meters: number, extra = '') => `<Trackpoint><Time>${time(seconds)}</Time><DistanceMeters>${meters}</DistanceMeters>${extra}</Trackpoint>`;
const lap = (seconds: number, points: readonly string[], summary = '', offset = 0) => `<Lap StartTime="${time(offset)}"><TotalTimeSeconds>${seconds}</TotalTimeSeconds>${summary}${points.length ? `<Track>${points.join('')}</Track>` : ''}</Lap>`;
const average = (value: number) => `<Extensions><ae:LX><ae:AvgSpeed>${value}</ae:AvgSpeed></ae:LX></Extensions>`;

async function importActivity(laps: string[], summary = '', selected?: string[], sport = 'Running') {
  const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:ae="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Activities><Activity Sport="${sport}">${summary}${laps.join('')}</Activity></Activities></TrainingCenterDatabase>`;
  const event = await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'), new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: selected } }));

  return event.getFirstActivity();
}

it('takes only directly owned distance totals and derives the missing lap from eligible endpoints', async () => {
  const points = [point(0, 100), point(1, 110), point(5, 130)];
  const a = await importActivity([lap(5, points)], '<DistanceMeters>30</DistanceMeters>');

  expect(a.getStat(DataDistance.type)?.getValue()).toBe(30);
  expect(isGeneratedStat(a, DataDistance.type)).toBe(false);
  const row = a.getLaps()[0];

  expect(row.getStat(DataDistance.type)?.getValue()).toBe(30);
  expect(isGeneratedStat(row, DataDistance.type)).toBe(true);
  expect(row.getStat(DataSpeedAvg.type)?.getValue()).toBe(6);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBe(6);
  const invalid = await importActivity([lap(5, [point(0, 100), point(1, 110), point(5, -10)])]);

  expect(invalid.getStat(DataDistance.type)?.getValue()).toBe(10);
  expect(invalid.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(10);
  const zero = await importActivity([lap(5, points, '<DistanceMeters>0</DistanceMeters>')], '<DistanceMeters>0</DistanceMeters>');

  expect(zero.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(zero.getLaps()[0].getStat(DataDistance.type)?.getValue()).toBe(0);
});

it.each([0, 4.125, 7])('preserves supplied lap average %s and max independently of generated activity rates', async supplied => {
  const points = [point(0, 0), point(1, 2), point(5, 6)];
  const laps = [lap(5, points, `<MaximumSpeed>44</MaximumSpeed>${average(supplied)}`)];
  const a = await importActivity(laps), selected = await importActivity(laps, '', [DataSpeed.type]);

  for (const candidate of [a, selected, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())))]) {
    const row = candidate.getLaps()[0];

    expect(row.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied);
    expect(row.getStat(DataSpeedMax.type)?.getValue()).toBe(44);
    expect(isGeneratedStat(row, DataSpeedAvg.type)).toBe(false);
    expect(isGeneratedStat(row, DataSpeedMax.type)).toBe(false);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(1.2, 12);
    expect(candidate.getStat(DataSpeedMax.type)?.getValue()).toBe(2);
    expect(isGeneratedStat(candidate, DataSpeedAvg.type)).toBe(true);
    expect(candidate.getStat(DataMovingTime.type)?.getValue()).toBe(row.getStat(DataMovingTime.type)?.getValue());
  }

  const explicitRoot = await importActivity(laps, `<MaximumSpeed>0</MaximumSpeed>${average(0)}`);
  expect(explicitRoot.getStat(DataSpeedMax.type)?.getValue()).toBe(0);
  expect(explicitRoot.getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
});

it('generates activity and fractional lap rates from the corroborated movement instead of counter jumps', async () => {
  const longitude = (meters: number) => meters * 180 / (6378137 * Math.PI);
  const seconds = [0, 0.276, ...Array.from({ length: 120 }, (_, index) => index + 1)];

  const points = seconds.map(second => point(second, second === 0 ? 0 : 10790,
    `<Position><LatitudeDegrees>0</LatitudeDegrees><LongitudeDegrees>${longitude(second * 10790.3 / 120)}</LongitudeDegrees></Position>`));

  const a = await importActivity([lap(120, points, '<DistanceMeters>10790</DistanceMeters>')]);
  const speed = nativeSpeedRecording(a)!;
  const expected = 10790.3 / 120;

  expect(a.getStat(DataDistance.type)?.getValue()).toBe(10790);
  expect(a.getStat(DataGNSSDistance.type)?.getValue()).toBe(10790.3);
  expect(nativeSpeedSummary(speed).average).toBeCloseTo(expected, 9);

  for (const scope of [a, a.getLaps()[0]]) {
    expect(scope.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(expected, 9);
    expect(scope.getStat(DataSpeedMax.type)?.getValue()).toBeCloseTo(expected, 8);
    expect(isGeneratedStat(scope, DataSpeedAvg.type)).toBe(true);
  }

  const recording = a.getStream(DataDistance.type);

  if (!isNativeStream(recording)) throw new Error('Expected retained native counter');
  expect(recording.getSamples()[1]).toMatchObject({ time: 276, value: 10790 });
});

it('uses independent supplied summary-only lap speeds without track precomputation', async () => {
  const a = await importActivity([lap(10, [], `<DistanceMeters>0</DistanceMeters><MaximumSpeed>0</MaximumSpeed>${average(0)}`),
    lap(30, [], `<DistanceMeters>100</DistanceMeters><MaximumSpeed>4.125</MaximumSpeed>${average(4.125)}`, 10)]);

  expect(a.getStat(DataDistance.type)?.getValue()).toBe(100);
  expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3.09375, 12);
  expect(a.getStat(DataSpeedMax.type)?.getValue()).toBe(4.125);
  expect(a.getLaps()[0].getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
  expect(a.hasStreamData(DataSpeed.type)).toBe(false);
});

it.each([DataSpeed.type, DataHeartRate.type])('preserves independent zero distance without native counters in %p selection', async selected => {
  const points = [0, 1, 2].map(seconds => `<Trackpoint><Time>${time(seconds)}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm><Extensions><ae:TPX><ae:Speed>2</ae:Speed></ae:TPX></Extensions></Trackpoint>`);
  const a = await importActivity([lap(2, points)], '<DistanceMeters>0</DistanceMeters>', [selected]);

  expect(a.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(a, DataDistance.type)).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.addStream(Stream.fromSamples(DataDistance.type, [{ time: 0, value: 0 }, { time: 1000, value: 4 }, { time: 2000, value: 9 }])));
  expect(restored.getStat(DataDistance.type)?.getValue()).toBe(0);
  expect(isGeneratedStat(restored, DataDistance.type)).toBe(false);
});

it('takes missing lap distances from the selected geographic path of a corroborated counter defect', async () => {
  const longitude = (meters: number) => meters * 180 / (6378137 * Math.PI);

  const make = (second: number) => point(second, second === 0 ? 0 : 10790,
    `<Position><LatitudeDegrees>0</LatitudeDegrees><LongitudeDegrees>${longitude(second * 10790.3 / 120)}</LongitudeDegrees></Position>`);

  const first = [0, .276, ...Array.from({ length: 60 }, (_, index) => index + 1)].map(make);
  const second = Array.from({ length: 61 }, (_, index) => make(index + 60));
  const a = await importActivity([lap(60, first), lap(60, second, '', 60)], '<DistanceMeters>10790</DistanceMeters>');

  expect(a.getStat(DataDistance.type)?.getValue()).toBe(10790);
  expect(isGeneratedStat(a, DataDistance.type)).toBe(false);
  expect(a.getLaps().map(row => row.getStat(DataDistance.type)?.getValue())).toEqual([5395.15, 5395.15]);
  expect(a.getLaps().every(row => isGeneratedStat(row, DataDistance.type))).toBe(true);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getLaps().map(row => row.getStat(DataDistance.type)?.getValue())).toEqual([5395.15, 5395.15]);
});

it('infers active swim length statistics from supported movement and preserves explicit rest', async () => {
  const points = [point(0, 100), point(1, 102), point(5, 106)];
  const cadence = '<Extensions><ae:LX><ae:AvgRunCadence>30</ae:AvgRunCadence></ae:LX></Extensions>';
  const inferred = await importActivity([lap(5, points, cadence)], '', undefined, 'Swimming');
  const supplied = await importActivity([lap(5, points, `<DistanceMeters>6</DistanceMeters>${cadence}`)], '', undefined, 'Swimming');
  const rest = await importActivity([lap(5, points, `<DistanceMeters>0</DistanceMeters><MaximumSpeed>0</MaximumSpeed>${cadence}`)], '', undefined, 'Swimming');

  for (const a of [inferred, supplied]) {
    const row = a.getLaps()[0];

    expect(row.getStat(DataActiveLap.type)?.getValue()).toBe(true);
    expect(row.getStat(DataDistance.type)?.getValue()).toBe(6);
    expect(row.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(1.2);
    expect(row.getStat(DataSWOLF25m.type)?.getValue()).toBeCloseTo(31.3);
    expect(row.getStat(DataSWOLF50m.type)?.getValue()).toBeCloseTo(62.5);
  }

  expect(isGeneratedStat(inferred.getLaps()[0], DataActiveLap.type)).toBe(true);
  expect(rest.getLaps()[0].getStat(DataActiveLap.type)?.getValue()).toBe(false);
  expect(rest.getLaps()[0].getStat(DataSWOLF25m.type)).toBeUndefined();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(inferred.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1), new DataStartEvent(5)]));
  const edited = restored.getLaps()[0];

  expect(edited.getStat(DataDistance.type)?.getValue()).toBe(2);
  expect(edited.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(2);
  expect(edited.getStat(DataSWOLF25m.type)?.getValue()).toBeCloseTo(18.8);
});

it('weights summary-only lap speeds by original timer precision independently of subdivisions', async () => {
  const one = lap(1.04, [], average(0));
  const whole = await importActivity([one, lap(1.06, [], average(4), 1.04)]);
  const split = await importActivity([one, lap(.53, [], average(4), 1.04), lap(.53, [], average(4), 1.57)]);

  for (const a of [whole, split]) {
    expect(a.getTimer()?.getValue()).toBe(2.1);
    expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(4 * 1.06 / 2.1, 12);
    expect(a.getLaps()[0].getTimer()?.getValue()).toBe(1.04);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    expect(restored.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(4 * 1.06 / 2.1, 12);
  }
});

it('retains the selected counter-derived Pace when timer changes cannot be reconstructed', async () => {
  const a = await importActivity([lap(2, [point(0, 0), point(1, 2), point(2, 4)])], '', [DataPace.type]);

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const prior = JSON.parse(JSON.stringify(a.toJSON()));

  expect(a.hasStreamData(DataPace.type)).toBe(true);
  expect(() => a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1)]))).toThrow('original native distance');
  expect(JSON.parse(JSON.stringify(a.toJSON()))).toEqual(prior);
});
