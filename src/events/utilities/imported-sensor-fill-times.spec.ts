import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataPower } from '../../data/data.power';
import { DataHeartRate } from '../../data/data.heart-rate';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { captureImportedSensorFillTimes } from './imported-sensor-fill-times';
import { ActivityUtilities } from './activity.utilities';

it('keeps source timestamps for other sensor filling without storing clock metadata or padding watts', () => {
  const make = (padded: boolean) => {
    const a = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'));
    a.addStream(
      new Stream(DataPower.type, padded ? [200, 0, 0, null, 0, 0, 0] : [200, null, null, null, null, null, null])
    );
    a.addStream(new Stream(DataHeartRate.type, [100, null, null, null, 110, null, null]));
    return a;
  };
  const a = make(false);
  const previous = make(true);
  captureImportedSensorFillTimes(a, [0, 1, 2, 4, 5, 6].map(i => new Date(i * 1000)));
  expect(a.generateTimeStream().getData()).toEqual([0, null, null, null, 4, null, null]);
  expect(a.generateTimeStream([DataPower.type]).getData()).toEqual([0, null, null, null, null, null, null]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(previous);
  expect(a.getStreamData(DataHeartRate.type)).toEqual(previous.getStreamData(DataHeartRate.type));
  expect(a.getStreamData(DataPower.type)).toEqual([200, null, null, null, null, null, null]);
  const filled = a.getStreamData(DataHeartRate.type).slice();
  const time = a.generateTimeStream().getData().slice();
  expect(filled).toEqual([100, 100, 100, null, 110, 110, 110]);
  expect(time).toEqual([0, 1, 2, null, 4, 5, 6]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  expect(a.getStreamData(DataHeartRate.type)).toEqual(filled);
  expect(a.generateTimeStream().getData()).toEqual(time);
  a.getStream(DataHeartRate.type).useFilter({ filterData: data => {
    data[0] = 999;

    return data;
  } });
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.getStream(DataHeartRate.type).clearFilters();
  expect(a.getStreamData(DataHeartRate.type)).toEqual(filled);
  expect(a.generateTimeStream().getData()).toEqual(time);

  const json = JSON.parse(JSON.stringify(a.toJSON()));
  expect(json.stats['Power Coverage']).toBeUndefined();
  expect(json.streams.every((s: any) => Object.keys(s).every(key => ['type', 'data'].includes(key)))).toBe(true);
  const restored = EventImporterJSON.getActivityFromJSON(json);
  expect(restored.getStreamData(DataHeartRate.type)).toEqual(a.getStreamData(DataHeartRate.type));
  expect(restored.getStreamData(DataPower.type)).toEqual(a.getStreamData(DataPower.type));
  expect(restored.generateTimeStream().getData()).toEqual(a.generateTimeStream().getData());

  // Replacing streams must not revive timestamps captured during the original import.
  a.getStream(DataHeartRate.type).setData([100, null, null, null, 110, null, null]);
  ActivityUtilities.addMissingDataToStreams(a);
  expect(a.getStreamData(DataHeartRate.type)).toEqual([100, null, null, null, 110, null, null]);
});


it.each(['remove', 'replace'] as const)('invalidates captured clock evidence on a %s sensor edit', edit => {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'));
  const power = new Stream(DataPower.type, [200, null, null, null, null, null, null]);
  const hr = new Stream(DataHeartRate.type, [100, null, null, null, 110, null, null]);
  activity.addStreams([power, hr]);
  captureImportedSensorFillTimes(activity, [0, 1, 2, 4, 5, 6].map(index => new Date(index * 1000)));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(hr.getData()).toEqual([100, 100, 100, null, 110, 110, 110]);

  if (edit === 'remove') activity.removeStream(power);
  else power.setData([200, null, null, null, null, null, null]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(hr.getData()).toEqual([100, null, null, null, 110, null, null]);
  expect(activity.generateTimeStream().getData()).toEqual([0, null, null, null, 4, null, null]);
});

it('retains native original evidence and its recorded Time while display fill repeats', () => {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'));

  const hr = Stream.fromSamples(DataHeartRate.type, [
    { time: 100, value: 100, id: 'first' },
    { time: 4100, value: 110, id: 'last' }
  ]);

  const original = hr.getSamples();
  activity.addStreams([new Stream(DataPower.type, [200, null, null, null, null, null, null]), hr]);
  captureImportedSensorFillTimes(activity, [0, 1, 2, 4, 5, 6].map(index => new Date(index * 1000)));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(hr.getData()).toEqual([100, 100, 100, null, 110, 110, 110]);
  expect(hr.getSamples()).toEqual(original);
  expect(hr.getRecordingRevision()).toBe(0);
  expect(activity.generateTimeStream().getData()).toEqual([0, null, null, null, 4, null, null]);
  activity.removeStream(DataPower.type);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(hr.getData()).toEqual([100, null, null, null, 110, null, null]);
  expect(hr.getSamples()).toEqual(original);
});
