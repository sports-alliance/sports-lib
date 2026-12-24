import { DataStrokeRateAvg } from '../../../../data/data.stroke-rate-avg';
import { DataStrokeRate } from '../../../../data/data.stroke-rate';
import { Lap } from '../../../../laps/lap';
import { LapTypes } from '../../../../laps/lap.types';
import { DataStrokeRateMin } from '../../../../data/data.stroke-rate-min';
import { DataStrokeRateMax } from '../../../../data/data.stroke-rate-max';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataDuration } from '../../../../data/data.duration';
import { DataPause } from '../../../../data/data.pause';
import { DataPace } from '../../../../data/data.pace';
import { DataPaceAvg, DataPaceAvgMinutesPerMile } from '../../../../data/data.pace-avg';
import { DataSwimPaceAvg } from '../../../../data/data.swim-pace-avg';
import { DOMParser } from '@xmldom/xmldom';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { Activity } from '../../../../activities/activity';
import { ActivityTypes } from '../../../../activities/activity.types';
import { Creator } from '../../../../creators/creator';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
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
import { DataSpeed, DataSpeedKilometersPerHour } from '../../../../data/data.speed';
import { DataSpeedAvg, DataSpeedAvgKilometersPerHour } from '../../../../data/data.speed-avg';
import { DataSpeedMax } from '../../../../data/data.speed-max';
import { generatedStatOwnership, isGeneratedStat } from '../../../../stats/generated-stat-ownership';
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

it('weights only eligible summary-only lap averages and retains independent maxima through regeneration', async () => {
  const laps = [lap(10, [], `<DistanceMeters>0</DistanceMeters><MaximumSpeed>0</MaximumSpeed>${average(0)}`),
    lap(20, [], '<DistanceMeters>100</DistanceMeters><MaximumSpeed>3</MaximumSpeed>', 10),
    lap(30, [], `<DistanceMeters>60</DistanceMeters>${average(2)}`, 30)];

  const a = await importActivity(laps, '', undefined, 'Swimming');
  const selected = await importActivity(laps, '', [DataHeartRate.type], 'Swimming');
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const candidate of [a, selected, restored]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');

    for (const events of [[], [new DataStopEvent(5), new DataStartEvent(10)], []]) {
      candidate.editAndRecalculate(() => candidate.setAllEvents(events));
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.5);
      expect(candidate.getStat(DataSpeedMax.type)?.getValue()).toBe(3);
      expect(candidate.getStat(DataMovingTime.type)).toBeUndefined();
      expect(candidate.hasStreamData(DataSpeed.type)).toBe(false);
      expect(candidate.getLaps()[1].getStat(DataSpeedAvg.type)).toBeUndefined();
      expect(candidate.getLaps()[2].getStat(DataSpeedMax.type)).toBeUndefined();
      expect(isGeneratedStat(candidate, DataSpeedAvg.type)).toBe(true);
    }
  }

  const supplied = await importActivity(laps, `<MaximumSpeed>0</MaximumSpeed>${average(0)}`);

  expect(supplied.getStat(DataSpeedAvg.type)?.getValue()).toBe(0);
  expect(supplied.getStat(DataSpeedMax.type)?.getValue()).toBe(0);
  const maximumOnly = await importActivity([lap(10, [], '<MaximumSpeed>3</MaximumSpeed>'), lap(10, [], '', 10)]);

  expect(maximumOnly.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(maximumOnly.getStat(DataSpeedMax.type)?.getValue()).toBe(3);
});

it('suppresses and restores summary-only fallback as the active speed family changes', async () => {
  const laps = [lap(10, [], average(0)), lap(20, [], '<MaximumSpeed>3</MaximumSpeed>', 10), lap(30, [], average(2), 30)];
  const measured = new Activity(new Date(start), new Date(start + 60000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  measured.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value: 4 }))));
  measured.addStream(Stream.fromSamples(DataHeartRate.type, Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value: 125 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(measured);
  const pace = EventImporterJSON.getActivityFromJSON(measured.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataPace.type, DataHeartRate.type] } }));
  const speed = EventImporterJSON.getActivityFromJSON(measured.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));
  const counter = new Activity(new Date(start), new Date(start + 60000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  counter.addStream(Stream.fromSamples(DataDistance.type, Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value: 4 * second }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(counter);
  const heart = await importActivity([lap(60, [0, 60].map(second => `<Trackpoint><Time>${time(second)}</Time><HeartRateBpm><Value>125</Value></HeartRateBpm></Trackpoint>`))]);

  expect(pace.toJSON().recording?.calculationState?.generatedStreams).toContain(DataPace.type);

  for (const supplied of [false, true]) for (const selective of [false, true]) {
    const target = await importActivity(laps, supplied ? `<MaximumSpeed>0</MaximumSpeed>${average(0)}` : '', selective ? [DataHeartRate.type] : undefined);

    if (!(target instanceof Activity)) throw new Error('Expected native activity');

    for (const candidate of [target, target.clone(), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())))]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      candidate.transferStreamsFrom(heart, { alignment: 'relative' });
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : 1.5);
      expect(candidate.getStat(DataSpeedMax.type)?.getValue()).toBe(supplied ? 0 : 3);
      candidate.transferStreamsFrom(pace, { alignment: 'relative' });
      expect(candidate.toJSON().recording?.calculationState?.summaryOnlySpeed).toBe(true);
      expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : undefined);

      const detached = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(detached.toJSON())));

      for (const current of [detached, restored]) {
        if (!(current instanceof Activity)) throw new Error('Expected native activity');
        current.recalculate();
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : undefined);
        expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(supplied ? 0 : undefined);
      }

      for (const current of [candidate, candidate.clone(), EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())))]) {
        if (!(current instanceof Activity)) throw new Error('Expected native activity');
        current.recalculate();
        expect(current.getStream(DataPace.type).getData().filter(value => value !== null)).toContain(250);
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : undefined);
        expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(supplied ? 0 : undefined);

        if (!supplied) expect(current.getStat(DataPaceAvg.type)).toBeUndefined();
        const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(current.toJSON())));

        expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : undefined);
        current.editAndRecalculate(() => current.removeStream(DataPace.type));
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : 1.5);
        expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(supplied ? 0 : 3);
      }

      for (const incoming of [measured, speed, counter]) {
        candidate.transferStreamsFrom(incoming, { alignment: 'relative' });
        expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : 4);
        expect(candidate.toJSON().recording?.calculationState?.summaryOnlySpeed).toBe(true);
        const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

        if (!(reopened instanceof Activity)) throw new Error('Expected native activity');

        if (incoming !== counter) reopened.editAndRecalculate(() => reopened.removeStream(DataSpeed.type));
        else reopened.transferStreamsFrom(heart, { alignment: 'relative' });
        expect(reopened.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : 1.5);
        expect(reopened.getStat(DataSpeedMax.type)?.getValue()).toBe(supplied ? 0 : 3);
        candidate.transferStreamsFrom(heart, { alignment: 'relative' });
        expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(supplied ? 0 : 1.5);
      }
    }
  }
});

it('retains the detached replacement without moving time and restores independent lap summaries after actual disposal', async () => {
  const measured = new Activity(new Date(start), new Date(start + 60000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const points = [0, 60].map(seconds => ({ time: seconds * 1000, value: 4 }));

  measured.addStream(Stream.fromSamples(DataSpeed.type, points));
  measured.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(measured);
  measured.removeStat(DataMovingTime.type);
  const pace = EventImporterJSON.getActivityFromJSON(measured.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataPace.type, DataHeartRate.type] } }));

  for (const summary of [average(0), average(2), '<MaximumSpeed>3</MaximumSpeed>']) {
    const target = await importActivity([lap(60, [], summary)]);
    const averageSpeed = target.getStat(DataSpeedAvg.type)?.getValue(), maximum = target.getStat(DataSpeedMax.type)?.getValue();

    if (!(target instanceof Activity)) throw new Error('Expected native activity');
    target.transferStreamsFrom(pace, { alignment: { offsetMs: 0 } });
    const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));
    const detached = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }));

    for (const current of [detached, EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(detached.toJSON())))]) {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');
      current.recalculate();
      expect(current.getStat(DataSpeedAvg.type)).toBeUndefined();
      expect(current.getStat(DataSpeedMax.type)).toBeUndefined();
    }

    for (const current of [target, reopened]) {
      if (!(current instanceof Activity)) throw new Error('Expected native activity');
      current.editAndRecalculate(() => current.removeStream(DataPace.type));
      current.editAndRecalculate(() => current.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
      expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(averageSpeed);
      expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(maximum);
      expect(current.hasStaleCalculations()).toBe(false);
    }
  }
});

it.each([DataPace.type, DataSpeedKilometersPerHour.type])('retires a whole transferred %s source when its moving time is replaced', async unit => {
  const points = Array.from({ length: 61 }, (_, second) => ({ time: second * 1000, value: 4 }));
  const make = () => new Activity(new Date(start), new Date(start + 60000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const heart = make();

  heart.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(heart);
  const baseline = await importActivity([lap(10, [], average(0) + '<MaximumSpeed>1</MaximumSpeed>'), lap(20, [], average(1.5) + '<MaximumSpeed>2</MaximumSpeed>', 10), lap(30, [], average(2) + '<MaximumSpeed>3</MaximumSpeed>', 30)]);

  for (const source of [DataDistance.type, DataSpeed.type]) for (const moving of ['absent', 'supplied', 'generated']) {
    const donor = make();

    donor.addStream(Stream.fromSamples(source, source === DataDistance.type ? points.map(row => ({ ...row, value: row.time / 500 })) : points));
    donor.addStream(Stream.fromSamples(DataHeartRate.type, points.map(row => ({ ...row, value: 125 }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
    expect(donor.getStat(DataMovingTime.type)?.getValue()).toBe(60);
    const prior = EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [unit, DataHeartRate.type] } }));
    const replacement = moving === 'generated' ? EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } })) : heart.clone();

    if (moving === 'supplied') replacement.addStat(new DataMovingTime(0));
    const target = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(baseline.toJSON())));

    if (!(target instanceof Activity)) throw new Error('Expected native activity');
    target.transferStreamsFrom(prior);
    const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(target.toJSON())));
    const direct = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(baseline.toJSON())));

    for (const candidate of [target, selected, direct]) {
      if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
      candidate.transferStreamsFrom(replacement);
      const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(candidate.toJSON())));

      for (const current of [candidate, reopened]) {
        if (!(current instanceof Activity)) throw new Error('Expected native activity');
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.5);
        expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(3);
        expect(current.getStat(DataMovingTime.type)?.getValue()).toBe(moving === 'generated' ? 60 : moving === 'supplied' ? 0 : undefined);
        const pause = () => current.editAndRecalculate(() => current.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));

        if (moving === 'generated') {
          const before = current.toJSON();

          expect(isGeneratedStat(current, DataMovingTime.type)).toBe(true);
          expect(pause).toThrow('requires the original native');
          expect(current.toJSON()).toEqual(before);
        } else pause();
        expect(current.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.5);
        expect(current.getStat(DataSpeedMax.type)?.getValue()).toBe(3);
      }
    }
  }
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

it('uses supplied cycles only after native swim movement qualifies and preserves explicit zero cadence', async () => {
  const points = [point(0, 100), point(1, 102), point(5, 106)];
  const cycles = '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>';
  const withZero = '<Extensions><ae:LX><ae:Steps>3</ae:Steps><ae:AvgRunCadence>0</ae:AvgRunCadence></ae:LX></Extensions>';
  const a = await importActivity([lap(5, points, cycles)], '', undefined, 'Swimming');
  const row = a.getLaps()[0];

  expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(36);
  expect(isGeneratedStat(row, DataStrokeRateAvg.type)).toBe(true);
  expect(row.getStat(DataSWOLF25m.type)?.getValue()).toBe(33.3);
  expect(row.getStat(DataSWOLF50m.type)?.getValue()).toBe(66.7);
  expect(a.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(36);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(36);
  expect(isGeneratedStat(restored.getLaps()[0], DataStrokeRateAvg.type)).toBe(true);

  for (const summary of [withZero, `<DistanceMeters>6</DistanceMeters>${withZero}`]) {
    const zero = await importActivity([lap(5, points, summary)], '', undefined, 'Swimming');

    expect(zero.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(0);
    expect(zero.getLaps()[0].getStat(DataSWOLF25m.type)).toBeUndefined();
  }
});

it('regenerates verified summary-only lap speed fallbacks after timer and stream edits', async () => {
  const a = await importActivity([lap(10, [], `<MaximumSpeed>0</MaximumSpeed>${average(0)}`), lap(30, [], `<MaximumSpeed>4</MaximumSpeed>${average(4)}`, 10)]);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(a instanceof Activity) || !(restored instanceof Activity)) throw new Error('Expected native activity');

  for (const variant of [a, restored, a.clone()]) {
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(variant.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
    variant.editAndRecalculate(() => variant.setAllEvents([new DataStopEvent(5), new DataStartEvent(10)]));
    variant.editAndRecalculate(() => variant.setAllEvents([]));
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(variant.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
    variant.editAndRecalculate(() => variant.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 41 }, (_, index) => ({ time: index * 1000, value: 2 })))));
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    variant.editAndRecalculate(() => variant.removeStream(DataSpeed.type));
    expect(variant.getStat(DataSpeedAvg.type)?.getValue()).toBe(3);
    expect(variant.getStat(DataSpeedMax.type)?.getValue()).toBe(4);
  }
});

it('preserves sub-50ms positive lap timers, elapsed time and computed pause through subdivisions and JSON', async () => {
  const original = await importActivity([lap(.04, [], average(2)), lap(.06, [], average(4), .04)]);
  const split = await importActivity([lap(.04, [], average(2)), lap(.03, [], average(4), .04), lap(.03, [], average(4), .07)]);

  for (const a of [original, split]) {
    expect(a.getTimer()?.getValue()).toBe(.1);
    expect(a.getDuration()?.getValue()).toBe(.1);
    expect(a.getStat(DataElapsedTime.type)?.getValue()).toBe(.1);
    expect(a.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(3.2, 12);

    for (const row of a.getLaps()) {
      expect(row.getStat(DataElapsedTime.type)?.getValue()).toBe(row.getTimer()?.getValue());
      expect(row.getPause()?.getValue()).toBe(0);
      expect(isGeneratedStat(row, DataElapsedTime.type)).toBe(true);
      expect(isGeneratedStat(row, DataPause.type)).toBe(true);
    }

    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

    expect(restored.getStat(DataElapsedTime.type)?.getValue()).toBe(.1);
    expect(restored.getTimer()?.getValue()).toBe(.1);
  }

  expect(split.getLaps()).toHaveLength(3);
});

it('computes exact elapsed and missing or supplied timer durations from fractional source endpoints', async () => {
  const xml = (summary: string) => `<TrainingCenterDatabase><Activities><Activity Sport="Running"><Lap StartTime="2026-01-01T00:00:00.000250Z">${summary}<Track><Trackpoint><Time>2026-01-01T00:00:00.000250Z</Time></Trackpoint><Trackpoint><Time>2026-01-01T00:00:02.000750Z</Time></Trackpoint></Track></Lap></Activity></Activities></TrainingCenterDatabase>`;

  for (const supplied of [false, true]) {
    const a = (await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml(supplied ? '<TotalTimeSeconds>2.0001</TotalTimeSeconds>' : ''), 'application/xml'))).getFirstActivity();

    const timer = supplied ? 2.0001 : 2.0005;

    for (const row of [a, ...a.getLaps()]) {
      expect(row.getStat(DataElapsedTime.type)?.getValue()).toBe(2.0005);
      expect(row.getStat(DataTimerTime.type)?.getValue()).toBe(timer);
      expect(row.getStat(DataDuration.type)?.getValue()).toBe(timer);
      expect(row.getStat(DataPause.type)?.getValue() ?? 0).toBe(supplied ? .0004 : 0);
      expect(isGeneratedStat(row, DataTimerTime.type)).toBe(!supplied);
    }
  }
});

it('does not attach a summary-only speed fallback to a selective recording with original movement', async () => {
  const points = [0, 1, 2].map(seconds => point(seconds, 2 * seconds, '<HeartRateBpm><Value>120</Value></HeartRateBpm>'));

  const a = await importActivity([lap(2, points, `<MaximumSpeed>4</MaximumSpeed>${average(4)}`)], '', [DataHeartRate.type]);

  expect(a.getStat(DataSpeedAvg.type)).toBeUndefined();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1)]));
  expect(restored.getStat(DataSpeedAvg.type)).toBeUndefined();
});

it('retains millisecond computed activity pause through movement attachment, editing and native JSON', async () => {
  const a = await importActivity([lap(.25, [point(0, 0), point(.251, 5)])]);

  for (const row of [a, ...a.getLaps()]) {
    expect(row.getStat(DataElapsedTime.type)?.getValue()).toBe(.251);
    expect(row.getStat(DataPause.type)?.getValue()).toBe(.001);
    expect(isGeneratedStat(row, DataPause.type)).toBe(true);
  }

  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(.2), new DataStartEvent(.23)]));
  expect(restored.getStat(DataPause.type)?.getValue()).toBe(.001);
  expect(restored.getLaps()[0].getStat(DataPause.type)?.getValue()).toBe(.001);
});

it.each([.016999999999999998, .017, .017000000000000005])('retains the original supplied elapsed limit at a neighboring representable timer value (%s)', async seconds => {
  const xml = `<TrainingCenterDatabase><Activities><Activity Sport="Running"><Lap StartTime="2026-01-01T00:00:00Z"><TotalTimeSeconds>${seconds}</TotalTimeSeconds><Track><Trackpoint><Time>2026-01-01T00:00:00Z</Time><DistanceMeters>0</DistanceMeters></Trackpoint></Track></Lap></Activity></Activities></TrainingCenterDatabase>`;
  const a = (await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'))).getFirstActivity();
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const activity of [a, restored]) for (const row of [activity, ...activity.getLaps()]) {
    expect(row.getStat(DataTimerTime.type)?.getValue()).toBe(seconds);
    expect(row.getStat(DataElapsedTime.type)?.getValue()).toBe(seconds);
    expect(row.getStat(DataPause.type)?.getValue()).toBe(0);
  }
});

it('refreshes cycle-derived stroke rate and SWOLF when a formerly stationary lap becomes active', async () => {
  const cycleSummary = (cycles: number) => `<Extensions><ae:LX><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const first = lap(10, [point(0, 0), point(10, 10)], cycleSummary(5));
  const second = lap(10, [point(10, 10), point(20, 10)], cycleSummary(10), 10);
  const a = await importActivity([first, second], '', undefined, 'Swimming');

  expect(a.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(30);
  expect(a.getLaps()[1].getStat(DataActiveLap.type)?.getValue()).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  const counter = restored.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const terminal = counter.getSamples().find(sample => sample.time === 20000)!;

  restored.editAndRecalculate(() => counter.updateSample?.(terminal.id, 20));
  expect(restored.getLaps()[1].getStat(DataActiveLap.type)?.getValue()).toBe(true);
  expect(restored.getLaps()[1].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(60);
  expect(restored.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(45);
  expect(restored.getStat(DataSWOLF25m.type)?.getValue()).toBe(43.8);
});

it('regenerates independently computed pause on a lap starting before the activity', async () => {
  const a = await importActivity([lap(.5, [point(1, 0), point(1.5, 5)], '', 1), lap(1, [point(.5, 0), point(1.751, 5)], '', .5)]);
  const row = a.getLaps()[1];

  expect(+row.startDate).toBeLessThan(+a.startDate);
  expect(row.getStat(DataPause.type)?.getValue()).toBe(.251);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getLaps()[1].getStat(DataPause.type)?.getValue()).toBe(.251);
});

it('uses precise prior lap endpoints when deciding whether a later stated start overlaps', async () => {
  const xml = `<TrainingCenterDatabase><Activities><Activity Sport="Running">
    <Lap StartTime="2026-01-01T00:00:00Z"><TotalTimeSeconds>1.0009</TotalTimeSeconds><Track><Trackpoint><Time>2026-01-01T00:00:00Z</Time></Trackpoint><Trackpoint><Time>2026-01-01T00:00:01.000900Z</Time></Trackpoint></Track></Lap>
    <Lap StartTime="2026-01-01T00:00:01.000100Z"><TotalTimeSeconds>1</TotalTimeSeconds><Track><Trackpoint><Time>2026-01-01T00:00:02Z</Time></Trackpoint><Trackpoint><Time>2026-01-01T00:00:03Z</Time></Trackpoint></Track></Lap>
    </Activity></Activities></TrainingCenterDatabase>`;

  const a = (await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'))).getFirstActivity();

  expect(+a.getLaps()[1].startDate).toBe(start + 2000);
  expect(a.getLaps()[1].getStat(DataElapsedTime.type)?.getValue()).toBe(1);
  expect(a.getLaps()[1].getStat(DataPause.type)?.getValue()).toBe(0);
});


it.each([false, true])('preserves independent recorded stroke rate after a selective movement edit (cycles=%s)', async cycles => {
  const summary = cycles ? '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>' : '';
  const rows = [100, 102, 103, 104, 105, 106].map((distance, second) => point(second, distance, '<Cadence>20</Cadence>'));
  const full = await importActivity([lap(5, rows, summary)], '', undefined, 'Swimming');
  const saved = JSON.parse(JSON.stringify(full.toJSON()));
  const selected = EventImporterJSON.getActivityFromJSON(saved, new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selected.clone().toJSON())));

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  const counter = restored.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const terminal = counter.getSamples().find(sample => sample.time === 5000)!;

  restored.editAndRecalculate(() => counter.updateSample?.(terminal.id, 107));

  for (const row of [restored, restored.getLaps()[0]]) {
    expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(20);
    expect(row.getStat(DataSWOLF25m.type)?.getValue()).toBe(23.8);
  }

  const before = restored.toJSON();
  expect(() => restored.editAndRecalculate(() => restored.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow('original Stroke Rate recording');
  expect(restored.toJSON()).toEqual(before);

  if (!(full instanceof Activity)) throw new Error('Expected native activity');
  const originalCounter = full.getStream(DataDistance.type);

  if (!isNativeStream(originalCounter)) throw new Error('Expected native counter');
  full.editAndRecalculate(() => originalCounter.updateSample?.(originalCounter.getSamples().find(sample => sample.time === 5000)!.id, 107));
  full.editAndRecalculate(() => full.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));

  for (const row of [full, full.getLaps()[0]]) for (const type of [DataStrokeRateMin.type, DataStrokeRateAvg.type, DataStrokeRateMax.type]) expect(row.getStat(type)?.getValue()).toBe(20);
  full.editAndRecalculate(() => full.setAllEvents([]));

  for (const row of [full, full.getLaps()[0]]) for (const type of [DataStrokeRateMin.type, DataStrokeRateAvg.type, DataStrokeRateMax.type]) expect(row.getStat(type)?.getValue()).toBe(20);
  expect(full.getStat(DataSWOLF25m.type)?.getValue()).toBe(23.8);
});


it.each([false, true])('keeps sparse stroke observations separate from cycle-derived rate (cycles=%s)', async cycles => {
  const summary = cycles ? '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>' : '';
  const rows = (terminal: number) => [point(0, 100, '<Cadence>20</Cadence>'), point(1, 102, '<Cadence>20</Cadence>'), point(5, terminal, '<Cadence>20</Cadence>')];
  const original = await importActivity([lap(5, rows(106), summary)], '', undefined, 'Swimming');
  const expected = await importActivity([lap(5, rows(107), summary)], '', undefined, 'Swimming');
  const stroke = original.getStream('Stroke Rate');

  if (!isNativeStream(stroke)) throw new Error('Expected native stroke recording');
  expect(stroke.getSamples().map(({ time, value }) => [time, value])).toEqual([[0, 20], [1000, 20], [5000, 20]]);

  for (const [index, row] of [original, original.getLaps()[0]].entries()) {
    expect(row.getStat(DataStrokeRateMin.type)?.getValue()).toBe(20);
    expect(row.getStat(DataStrokeRateMax.type)?.getValue()).toBe(20);
    expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(cycles ? 36 : undefined);
    expect(isGeneratedStat(row, DataStrokeRateMin.type)).toBe(true);
    expect(isGeneratedStat(row, DataStrokeRateMax.type)).toBe(true);
    expect(generatedStatOwnership(row)?.get(DataStrokeRateAvg.type)?.method).toBe(cycles ? index === 0 ? 'laps' : 'cycles' : undefined);
  }

  const selected = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const counter = selected.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  selected.editAndRecalculate(() => counter.updateSample?.(counter.getSamples().find(sample => sample.time === 5000)!.id, 107));

  for (const copy of [selected, EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    const reference = [expected, expected.getLaps()[0]];

    for (const [index, row] of [copy, copy.getLaps()[0]].entries()) for (const type of [DataStrokeRateMin.type, DataStrokeRateMax.type, DataStrokeRateAvg.type, DataSWOLF25m.type, DataSWOLF50m.type]) {
      expect(row.getStat(type)?.getValue()).toBe(reference[index].getStat(type)?.getValue());
      expect(isGeneratedStat(row, type)).toBe(isGeneratedStat(reference[index], type));
    }
  }
});


it('regenerates a lap-derived activity stroke rate when a stationary cycle lap becomes eligible', async () => {
  const cycleSummary = (cycles: number) => `<Extensions><ae:LX><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const a = await importActivity([lap(10, [point(0, 0), point(10, 10)], cycleSummary(5)), lap(10, [point(10, 10), point(20, 10)], cycleSummary(10), 10)], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  a.getLaps()[0].addStat(new DataStrokeRateAvg(30));
  a.removeStat(DataStrokeRateAvg.type);
  a.recalculate();
  expect(a.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(30);
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const counter = selected.getStream(DataDistance.type);

  if (!isNativeStream(counter)) throw new Error('Expected native counter');
  const terminal = counter.getSamples().find(sample => sample.time === 20000)!;

  selected.editAndRecalculate(() => counter.updateSample?.(terminal.id, 20));
  expect(selected.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(45);
  expect(selected.getStat(DataSWOLF25m.type)?.getValue()).toBe(43.8);
  selected.editAndRecalculate(() => counter.updateSample?.(terminal.id, 10));
  expect(selected.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(30);
});


it.each([[14.399999, 13], [14.4, 13], [14.400001, 12]])('refreshes timer-owned cycle estimates and pause summaries from the current totals (%s s)', async (timer, rate) => {
  const points = Array.from({ length: 16 }, (_, index) => point(index, index));
  const cycles = '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>';
  const fresh = (seconds: number) => importActivity([lap(seconds, points, cycles)], '', undefined, 'Swimming');
  const original = await fresh(15), expected = await fresh(timer);
  const reopened = EventImporterJSON.getActivityFromJSON(original.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataDistance.type] } }));
  const types = [DataTimerTime.type, DataPause.type, DataMovingTime.type, DataStrokeRateAvg.type, DataSWOLF25m.type, DataSWOLF50m.type];
  const snapshot = (a: typeof original) => [a, ...a.getLaps()].map(row => types.map(type => [row.getStat(type)?.getValue(), isGeneratedStat(row, type)]));
  const initial = snapshot(original), updated = snapshot(expected);

  if (!(original instanceof Activity)) throw new Error('Expected native activity');
  expect(expected.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(rate);
  expect(expected.getLaps()[0].getStat(DataStrokeRateAvg.type)?.getValue()).toBe(rate);

  for (const candidate of [original, reopened, original.clone()]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    const write = (value: number) => [candidate, ...candidate.getLaps()].forEach(row => row.addStat(new DataTimerTime(value)));

    candidate.editAndRecalculate(() => write(timer));
    expect(snapshot(candidate)).toEqual(updated);
    expect(snapshot(EventImporterJSON.getActivityFromJSON(candidate.toJSON()))).toEqual(updated);
    write(15);
    candidate.recalculate();
    expect(snapshot(candidate)).toEqual(initial);
  }
});

it('preserves independent zero swim summaries while refreshing timer-derived siblings', async () => {
  const points = Array.from({ length: 16 }, (_, index) => point(index, index));
  const a = await importActivity([lap(15, points, '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>')], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const targets = [a, ...a.getLaps()];
  targets.forEach(row => {
    row.addStat(new DataPause(0));
    row.addStat(new DataMovingTime(0));
    row.addStat(new DataSWOLF25m(0));
  });
  a.editAndRecalculate(() => targets.forEach(row => row.addStat(new DataTimerTime(14.4))));

  for (const row of targets) {
    for (const type of [DataPause.type, DataMovingTime.type, DataSWOLF25m.type]) {
      expect(row.getStat(type)?.getValue()).toBe(0);
      expect(isGeneratedStat(row, type)).toBe(false);
    }

    expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(13);
    expect(row.getStat(DataSWOLF50m.type)?.getValue()).toBeCloseTo(60.8);
  }
});


it.each([false, true])('withdraws generated lap estimates when the independent timer is removed (supplied pause=%s)', async supplied => {
  const a = await importActivity([lap(8, [point(0, 0), point(5, 5), point(10, 10)], '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>')], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const row = a.getLaps()[0];

  expect(row.getStat(DataPause.type)?.getValue()).toBe(2);
  expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(23);

  if (supplied) row.addStat(new DataPause(0));
  a.editAndRecalculate(() => row.removeStat(DataTimerTime.type));

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    const lap = candidate.getLaps()[0];

    expect(lap.getStat(DataPause.type)?.getValue()).toBe(supplied ? 0 : undefined);
    expect(lap.getStat(DataStrokeRateAvg.type)).toBeUndefined();
    expect(lap.getStat(DataSWOLF25m.type)).toBeUndefined();
    expect(candidate.getStat(DataStrokeRateAvg.type)).toBeUndefined();
  }

  a.editAndRecalculate(() => row.addStat(new DataTimerTime(8)));
  expect(row.getStat(DataPause.type)?.getValue()).toBe(supplied ? 0 : 2);
  expect(row.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(23);
});


it('refreshes timer-weighted lap speed, its generated conversions and SWOLF without changing supplied summaries', async () => {
  const lapSummary = (speed: number, cycles: number) => `<Extensions><ae:LX><ae:AvgSpeed>${speed}</ae:AvgSpeed><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const rows = (offset: number) => [0, 5, 10].map(delta => `<Trackpoint><Time>${time(offset + delta)}</Time><HeartRateBpm><Value>140</Value></HeartRateBpm></Trackpoint>`);
  const fresh = (timer: number) => importActivity([lap(timer, rows(0), lapSummary(1, 3)), lap(10, rows(10), lapSummary(2, 4), 10)], '', undefined, 'Swimming');
  const original = await fresh(10), expected = await fresh(5);

  if (!(original instanceof Activity)) throw new Error('Expected native activity');
  const types = [DataSpeedAvg.type, DataPaceAvg.type, DataPaceAvgMinutesPerMile.type, DataSpeedAvgKilometersPerHour.type, DataStrokeRateAvg.type, DataSWOLF25m.type, DataSWOLF50m.type];
  const values = (a: Pick<Activity, 'getStat'>) => types.map(type => a.getStat(type)?.getValue());

  expect(expected.getStat(DataSpeedAvg.type)?.getValue()).toBeCloseTo(5 / 3, 12);
  expect(expected.getStat(DataStrokeRateAvg.type)?.getValue()).toBe(30);
  expect(expected.getStat(DataSWOLF25m.type)?.getValue()).toBe(22.5);

  for (const candidate of [original, original.clone(), EventImporterJSON.getActivityFromJSON(original.toJSON())]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    const supplied = new DataPaceAvgMinutesPerMile(candidate.getStat<number>(DataPaceAvgMinutesPerMile.type)!.getValue());
    candidate.addStat(supplied);
    candidate.editAndRecalculate(() => {
      candidate.getLaps()[0].addStat(new DataTimerTime(5));
      candidate.addStat(new DataTimerTime(15));
    });
    const target = values(expected);
    target[types.indexOf(DataPaceAvgMinutesPerMile.type)] = supplied.getValue();

    expect(values(candidate)).toEqual(target);
    expect(values(EventImporterJSON.getActivityFromJSON(candidate.toJSON()))).toEqual(target);
    expect(candidate.getStat(DataPaceAvgMinutesPerMile.type)).toBe(supplied);
    expect(candidate.getLaps().map(row => row.getStat(DataSpeedAvg.type)?.getValue())).toEqual([1, 2]);
    expect(candidate.getLaps().every(row => !isGeneratedStat(row, DataSpeedAvg.type))).toBe(true);
  }
});

it('retires the summary-only speed average when its eligible lap timers disappear while retaining an independent pace', async () => {
  const a = await importActivity([lap(10, [], `<MaximumSpeed>2</MaximumSpeed>${average(1)}`), lap(10, [], `<MaximumSpeed>3</MaximumSpeed>${average(2)}`, 10)]);

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const pace = new DataPaceAvg(a.getStat<number>(DataPaceAvg.type)!.getValue());
  a.addStat(pace);
  const milePace = a.getStat(DataPaceAvgMinutesPerMile.type);
  expect(milePace).toBeDefined();
  a.editAndRecalculate(() => a.getLaps().forEach(row => row.removeStat(DataTimerTime.type)));

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(candidate.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(candidate.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
    expect(candidate.getStat(DataSpeedMax.type)?.getValue()).toBe(3);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(pace.getValue());
    expect(candidate.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(milePace!.getValue());
  }
});


it('refreshes generated speed conversions and SWOLF after supplied activity and lap averages change', async () => {
  const summary = (speed: number, cycles: number) => `<Extensions><ae:LX><ae:AvgSpeed>${speed}</ae:AvgSpeed><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const a = await importActivity([lap(10, [], summary(1, 3)), lap(10, [], summary(2, 4), 10)], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const first = a.getLaps()[0];
  const supplied = new DataSwimPaceAvg(first.getStat<number>(DataSwimPaceAvg.type)!.getValue());
  first.addStat(supplied);
  first.addStat(new DataSpeedAvg(2.5));
  const pending = EventImporterJSON.getActivityFromJSON(a.toJSON());

  if (!(pending instanceof Activity)) throw new Error('Expected native activity');
  // Reopening retains the pending summaries until explicit recalculation.
  expect(pending.getLaps()[0].getStat(DataPaceAvg.type)?.getValue()).toBe(1000);

  for (const candidate of [a, a.clone(), pending]) {
    candidate.recalculate();
    const lap = candidate.getLaps()[0];
    expect(lap.getStat(DataPaceAvg.type)?.getValue()).toBe(400);
    expect(lap.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(supplied.getValue());
    expect(lap.getStat(DataSWOLF25m.type)?.getValue()).toBe(13);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(2.25);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBeCloseTo(1000 / 2.25, 12);
    const unit = candidate.getStat<number>(DataSpeedAvgKilometersPerHour.type)!;
    candidate.addStat(new DataSpeedAvgKilometersPerHour(unit.getValue()));
    candidate.editAndRecalculate(() => candidate.addStat(new DataSpeedAvg(3.75)));
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(3.75);
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBeCloseTo(1000 / 3.75, 12);
    expect(candidate.getStat(DataSpeedAvgKilometersPerHour.type)?.getValue()).toBe(unit.getValue());
    expect(isGeneratedStat(candidate, DataSpeedAvgKilometersPerHour.type)).toBe(false);
    expect(candidate.getStat(DataSWOLF25m.type)?.getValue()).toBe(9);
  }
});

it('refreshes a generated per-mile pace from its supplied pace and SWOLF from its supplied stroke rate', async () => {
  const summary = (speed: number, cycles: number) => `<Extensions><ae:LX><ae:AvgSpeed>${speed}</ae:AvgSpeed><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const a = await importActivity([lap(10, [], summary(1, 3)), lap(10, [], summary(2, 4), 10)], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const swolf = new DataSWOLF25m(a.getStat<number>(DataSWOLF25m.type)!.getValue());
  a.addStat(swolf);
  a.editAndRecalculate(() => {
    a.addStat(new DataPaceAvg(500));
    a.addStat(new DataStrokeRateAvg(30));
  });

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(candidate.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
    expect(candidate.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBeCloseTo(804.67, 12);
    expect(candidate.getStat(DataSWOLF25m.type)?.getValue()).toBe(swolf.getValue());
    expect(candidate.getStat(DataSWOLF50m.type)?.getValue()).toBe(50);
    expect(isGeneratedStat(candidate, DataSWOLF25m.type)).toBe(false);
    expect(isGeneratedStat(candidate, DataSWOLF50m.type)).toBe(true);
  }
});


it('retires dependent lap summaries when an independent speed parent is withdrawn before saving', async () => {
  const summary = (speed: number, cycles: number) => `<MaximumSpeed>${speed + 2}</MaximumSpeed><Extensions><ae:LX><ae:AvgSpeed>${speed}</ae:AvgSpeed><ae:Steps>${cycles}</ae:Steps></ae:LX></Extensions>`;
  const a = await importActivity([lap(10, [], summary(1, 3)), lap(10, [], summary(2, 4), 10)], '', undefined, 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  const row = a.getLaps()[0];
  const supplied = new DataSwimPaceAvg(row.getStat<number>(DataSwimPaceAvg.type)!.getValue());
  row.addStat(supplied);
  const before = a.toJSON();
  expect(() => a.editAndRecalculate(() => {
    row.removeStat(DataSpeedAvg.type);
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(a.toJSON()).toEqual(before);
  row.removeStat(DataSpeedAvg.type);
  const pending = EventImporterJSON.getActivityFromJSON(a.toJSON());

  if (!(pending instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [a, a.clone(), pending]) {
    const lap = candidate.getLaps()[0];

    expect(lap.getStat(DataSpeedAvg.type)).toBeUndefined();
    expect(lap.getStat(DataPaceAvg.type)).toBeUndefined();
    expect(lap.getStat(DataSWOLF25m.type)).toBeUndefined();
    expect(lap.getStat(DataSwimPaceAvg.type)?.getValue()).toBe(supplied.getValue());
    candidate.recalculate();
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(2);
    expect(lap.getStat(DataPaceAvg.type)).toBeUndefined();
    candidate.editAndRecalculate(() => lap.addStat(new DataSpeedAvg(1)));
    expect(lap.getStat(DataPaceAvg.type)?.getValue()).toBe(1000);
    expect(lap.getStat(DataSWOLF25m.type)?.getValue()).toBe(32.5);
    expect(candidate.getStat(DataSpeedAvg.type)?.getValue()).toBe(1.5);
  }
});

it('withdraws generated activity pace units and SWOLF only with their actual supplied parent', () => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Swimming, new Creator('synthetic'));
  a.addStat(new DataSpeedAvg(2));
  a.addStat(new DataStrokeRateAvg(30));
  a.recalculate();
  const supplied = new DataPaceAvgMinutesPerMile(a.getStat<number>(DataPaceAvgMinutesPerMile.type)!.getValue());
  a.addStat(supplied);
  a.removeStat(DataSpeedAvg.type);
  const pending = EventImporterJSON.getActivityFromJSON(a.toJSON());

  if (!(pending instanceof Activity)) throw new Error('Expected native activity');
  pending.recalculate();
  expect(pending.getStat(DataSpeedAvg.type)).toBeUndefined();
  expect(pending.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(pending.getStat(DataSpeedAvgKilometersPerHour.type)).toBeUndefined();
  expect(pending.getStat(DataSWOLF25m.type)).toBeUndefined();
  expect(pending.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(supplied.getValue());
  expect(isGeneratedStat(pending, DataPaceAvgMinutesPerMile.type)).toBe(false);
  pending.editAndRecalculate(() => pending.addStat(new DataSpeedAvg(2)));
  expect(pending.getStat(DataPaceAvg.type)?.getValue()).toBe(500);
  expect(pending.getStat(DataSWOLF25m.type)?.getValue()).toBe(18.8);
});


it('retires SWOLF only when the actual selected lap stroke-rate parent is withdrawn', () => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Swimming, new Creator('synthetic'));
  const lap = new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual);
  lap.addStat(new DataSpeedAvg(2));
  lap.addStat(new DataStrokeRateAvg(20));
  lap.addStat(new DataStrokeRate(30));
  a.addLap(lap);
  a.recalculate();
  expect(lap.getStat(DataSWOLF25m.type)?.getValue()).toBe(16.7);
  lap.removeStat(DataStrokeRate.type);
  expect(lap.getStat(DataSWOLF25m.type)?.getValue()).toBe(16.7);
  lap.removeStat(DataStrokeRateAvg.type);
  expect(lap.getStat(DataSWOLF25m.type)).toBeUndefined();
  a.editAndRecalculate(() => lap.addStat(new DataStrokeRate(30)));
  expect(lap.getStat(DataSWOLF25m.type)?.getValue()).toBe(18.8);
  lap.removeStat(DataStrokeRate.type);
  expect(lap.getStat(DataSWOLF25m.type)).toBeUndefined();
});


it('permits a located pause on a Distance-only import that never created sensor stroke summaries', async () => {
  const rows = Array.from({ length: 6 }, (_, index) => point(index, 100 + index, `<Cadence>${index === 1 ? 70 : 20}</Cadence>`));
  const a = await importActivity([lap(5, rows, '<Extensions><ae:LX><ae:Steps>3</ae:Steps></ae:LX></Extensions>')], '', [DataDistance.type], 'Swimming');

  if (!(a instanceof Activity)) throw new Error('Expected native activity');
  expect(a.getStat(DataStrokeRateMax.type)).toBeUndefined();
  expect(a.getLaps()[0].getStat(DataStrokeRateMax.type)).toBeUndefined();
  expect(generatedStatOwnership(a.getLaps()[0])?.get(DataStrokeRateAvg.type)?.method).toBe('cycles');
  expect(() => a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).not.toThrow();
  expect(a.getStat(DataStrokeRateMax.type)).toBeUndefined();
  expect(a.getLaps()[0].getStat(DataStrokeRateMax.type)).toBeUndefined();
});


it.each([false, true])('retires a generated pace unit when its immediate parent is deliberately removed (supplied unit=%s)', supplied => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('synthetic'));
  a.addStat(new DataSpeedAvg(2.5));
  a.recalculate();
  const unit = a.getStat<number>(DataPaceAvgMinutesPerMile.type)!;
  const previous = unit.getValue();

  if (supplied) a.addStat(new DataPaceAvgMinutesPerMile(previous));
  a.removeStat(DataPaceAvg.type);
  const pending = EventImporterJSON.getActivityFromJSON(a.toJSON());

  if (!(pending instanceof Activity)) throw new Error('Expected native activity');
  expect(pending.getStat(DataPaceAvg.type)).toBeUndefined();
  expect(pending.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(supplied ? previous : undefined);
  pending.removeStat(DataSpeedAvg.type);
  pending.recalculate();
  expect(pending.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(supplied ? previous : undefined);
  pending.editAndRecalculate(() => pending.addStat(new DataSpeedAvg(2.5)));
  expect(pending.getStat(DataPaceAvg.type)?.getValue()).toBe(400);
  expect(pending.getStat(DataPaceAvgMinutesPerMile.type)?.getValue()).toBe(previous);
  expect(isGeneratedStat(pending, DataPaceAvgMinutesPerMile.type)).toBe(!supplied);
});
