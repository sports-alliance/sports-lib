import { omittedFitChartMeasurements, omittedMeasurements } from '../adapters/importers/omitted-measurement-times';
import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { setRecordingTimeline } from '../../activities/activity-recording-timeline';
import { Creator } from '../../creators/creator';
import { DataPower } from '../../data/data.power';
import { DataHeartRate } from '../../data/data.heart-rate';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { captureImportedSensorFillTimes } from './imported-sensor-fill-times';
import { ActivityUtilities } from './activity.utilities';
import { DOMParser } from '@xmldom/xmldom';
import { SportsLib } from '../../index';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { hasNativeRecording, isInternalStream, recordedGrid, sensorSourceGrid } from '../../streams/stream-views';
import { FitBaseType, FitEncoder } from 'fit-file-parser/encoder';
import { streamRead } from '../../streams/stream-internal';

const seconds = [0, 1, 2, 4, 5, 6];
const timestamp = (second: number) => new Date(Date.UTC(2025, 0, 1, 0, 0, second));
const rawHeartRate = [100, null, null, null, 110, null, null];
const filledHeartRate = [100, 100, 100, null, 110, 110, 110];
const rawPower = [200, null, null, null, null, null, null];
const filledTime = [0, 1, 2, null, 4, 5, 6];

const options = (selective: boolean) => new ActivityParsingOptions(selective
  ? { streams: { includeTypes: ['Heart Rate', 'Power', 'Speed'] } }
  : {});

async function tcxActivity(selective: boolean) {
  const points = seconds.map(second => `<Trackpoint><Time>${timestamp(second).toISOString()}</Time>${
    second === 0 || second === 4 ? `<HeartRateBpm><Value>${second === 0 ? 100 : 110}</Value></HeartRateBpm>` : ''
  }${second === 0 ? '<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Speed>5</Speed><Watts>200</Watts></TPX></Extensions>' : ''}</Trackpoint>`).join('');

  const document = new DOMParser().parseFromString(`<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Lap StartTime="${timestamp(0).toISOString()}"><TotalTimeSeconds>6</TotalTimeSeconds><Track>${points}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`, 'application/xml');

  return (await SportsLib.importFromTCX(document, options(selective))).getFirstActivity();
}

async function gpxActivity(selective: boolean) {
  const points = seconds.map(second => `<trkpt lat="45" lon="7"><time>${timestamp(second).toISOString()}</time><extensions>${
    second === 0 || second === 4 ? `<heartrate>${second === 0 ? 100 : 110}</heartrate>` : ''
  }${second === 0 ? '<speed>5</speed><power>200</power>' : ''}</extensions></trkpt>`).join('');

  return (await SportsLib.importFromGPX(`<gpx version="1.1" creator="Synthetic" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>cycling</type><trkseg>${points}</trkseg></trk></gpx>`, DOMParser, options(selective))).getFirstActivity();
}

async function fitActivity(selective: boolean) {
  const start = FitEncoder.toFitTimestamp(timestamp(0));
  const encoder = new FitEncoder();

  const field = (number: number, value: number, baseType = FitBaseType.Uint8) => ({ number, value, baseType,
    size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1 });

  encoder.writeMessage(0, [field(0, 4, FitBaseType.Enum), field(4, start, FitBaseType.Uint32)]);
  seconds.forEach(second => encoder.writeMessage(20, [field(253, start + second, FitBaseType.Uint32),
    ...(second === 0 || second === 4 ? [field(3, second === 0 ? 100 : 110)] : []),
    ...(second === 0 ? [field(7, 200, FitBaseType.Uint16), field(6, 5000, FitBaseType.Uint16)] : [])]));
  encoder.writeMessage(18, [field(254, 0, FitBaseType.Uint16), field(253, start + 6, FitBaseType.Uint32),
    field(2, start, FitBaseType.Uint32), field(5, 2, FitBaseType.Enum), field(7, 6000, FitBaseType.Uint32),
    field(8, 6000, FitBaseType.Uint32)]);

  return (await SportsLib.importFromFit(new Uint8Array(encoder.close()).buffer, options(selective))).getFirstActivity();
}

describe.each([['TCX', tcxActivity], ['GPX', gpxActivity], ['FIT', fitActivity]] as const)('%s imported clock', (format, read) => {
  it.each([false, true])('preserves unchanged regeneration with selective=%s', async selective => {
    const activity = await read(selective);

    if (selective) expect(activity.getAllStreams().map(stream => stream.type).sort()).toEqual(['Heart Rate', 'Power', 'Speed']);

    for (let repeat = 0; repeat < 3; repeat++) {
      expect(activity.getStreamData(DataHeartRate.type)).toEqual(filledHeartRate);
      expect(activity.generateTimeStream().getData()).toEqual(format === 'GPX' && !selective ? filledTime : [0, null, null, null, 4, null, null]);
      const heartRate = activity.getStream(DataHeartRate.type);
      expect(recordedGrid(heartRate)).toEqual(rawHeartRate);

      if (!isInternalStream(heartRate) || !hasNativeRecording(heartRate)) throw new Error('Expected native HR recording');
      expect(heartRate.getSamples().map(sample => [sample.time, sample.value])).toEqual([[0, 100], [4000, 110]]);

      expect(activity.getStreamData(DataPower.type)).toEqual(rawPower);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    }

    if (selective) {
      activity.getStream(DataPower.type).setData(rawPower);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
      expect(activity.getStreamData(DataHeartRate.type)).toEqual(rawHeartRate);
      expect(activity.generateTimeStream().getData()).toEqual([0, null, null, null, 4, null, null]);
    }
  });

  it.each([false, true])('restores prepared native fill after undoing a pending Date (selective=%s)', async selective => {
    const activity = await read(selective);
    const before = activity.getStreamData(DataHeartRate.type).slice(), end = +activity.endDate;
    const selection = options(true);

    activity.endDate.setTime(end - 3000);
    const wire = activity.toJSON();
    const full = EventImporterJSON.getActivityFromJSON(wire), selected = EventImporterJSON.getActivityFromJSON(wire, selection);

    for (const candidate of [activity, activity.clone?.(), full, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON(), selection)]) {
      if (!candidate) throw new Error('Expected library activity');
      candidate.endDate.setTime(end);
      expect(candidate.getStreamData(DataHeartRate.type)).toEqual(before);
      candidate.recalculate?.();
      expect(candidate.getStreamData(DataHeartRate.type)).toEqual(before);
      expect(EventImporterJSON.getActivityFromJSON(candidate.toJSON()).getStreamData(DataHeartRate.type)).toEqual(before);
    }
  });

  it('rebinds prepared fill to the receiver of a whole relative transfer', async () => {
    const source = await read(true);
    const expected = source.getStreamData(DataHeartRate.type).slice();

    for (const [offset, alignment] of [[-20000, 'relative'], [20000, { offsetMs: 0 }]] as const) {
      const target = new Activity(new Date(+source.startDate + offset), new Date(+source.endDate + offset), source.type, new Creator('Synthetic'));
      target.transferStreamsFrom(source, { alignment });
      expect(target.getStreamData(DataHeartRate.type)).toEqual(expected);
      expect(+target.startDate).toBe(+source.startDate + offset);
      expect(+target.endDate).toBe(+source.endDate + offset);
      target.recalculate();
      expect(target.getStreamData(DataHeartRate.type)).toEqual(expected);
      const opened = EventImporterJSON.getActivityFromJSON(target.toJSON());

      expect(opened.getStreamData(DataHeartRate.type)).toEqual(expected);
      expect(+opened.startDate).toBe(+target.startDate);
    }
  });

  it.each([false, true])('preserves imported slot occupancy when both Dates shift (held=%s)', async held => {
    const source = await read(true);
    const expected = source.getStreamData(DataHeartRate.type).slice(), original = recordedGrid(source.getStream(DataHeartRate.type));
    const time = source.generateTimeStream().getData();
    const start = +source.startDate + 2000, end = +source.endDate + 2000;

    if (held) {
      source.startDate.setTime(start);
      source.endDate.setTime(end);
    } else {
      source.endDate = new Date(end);
      source.startDate = new Date(start);
    }

    for (const donor of [source, source.clone?.(), EventImporterJSON.getActivityFromJSON(source.toJSON())]) {
      if (!donor) throw new Error('Expected library activity');
      const target = new Activity(new Date(start + 3000), new Date(end + 3000), source.type, new Creator('Synthetic'));
      target.transferStreamsFrom(donor, { alignment: 'relative' });
      target.recalculate();

      for (const candidate of [target, EventImporterJSON.getActivityFromJSON(target.toJSON())]) {
        expect(candidate.getStreamData(DataHeartRate.type)).toEqual(expected);
        expect(recordedGrid(candidate.getStream(DataHeartRate.type))).toEqual(original);
        expect(candidate.generateTimeStream().getData()).toEqual(time);
      }
    }

    source.recalculate?.();
    expect(source.getStreamData(DataHeartRate.type)).toEqual(expected);
  });
});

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

  const json = JSON.parse(JSON.stringify(a.toJSON({ format: 'legacy' })));
  expect(json.stats['Power Coverage']).toBeUndefined();
  expect(json.streams.every((s: any) => Object.keys(s).every(key => ['type', 'data'].includes(key)))).toBe(true);
  const restored = EventImporterJSON.getActivityFromJSON(json);
  expect(restored.getStreamData(DataHeartRate.type)).toEqual(a.getStreamData(DataHeartRate.type));
  expect(restored.getStreamData(DataPower.type)).toEqual(a.getStreamData(DataPower.type));
  expect(restored.generateTimeStream().getData()).toEqual(a.generateTimeStream().getData());

  const nativeJSON = JSON.parse(JSON.stringify(a.toJSON()));
  const context = nativeJSON.streams.find((s: { role?: string }) => s.role === 'source-context');
  expect(context?.sourceContext?.fillTimes).toBeDefined();
  const nativeRestored = EventImporterJSON.getActivityFromJSON(nativeJSON);
  expect(nativeRestored.getStreamData(DataHeartRate.type)).toEqual(a.getStreamData(DataHeartRate.type));
  expect(nativeRestored.getStreamData(DataPower.type)).toEqual(a.getStreamData(DataPower.type));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(nativeRestored);
  expect(nativeRestored.getStreamData(DataHeartRate.type)).toEqual(filled);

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

it('does not restore prior imported fill after a genuine sensor edit on a pending clock', async () => {
  const activity = await tcxActivity(true), end = +activity.endDate;
  activity.endDate.setTime(end - 3000);
  const pending = EventImporterJSON.getActivityFromJSON(activity.toJSON());

  pending.getStream(DataPower.type).setData(rawPower);
  pending.endDate.setTime(end);
  pending.recalculate?.();
  expect(pending.getStreamData(DataHeartRate.type)).toEqual(rawHeartRate);
  expect(EventImporterJSON.getActivityFromJSON(pending.toJSON()).getStreamData(DataHeartRate.type)).toEqual(rawHeartRate);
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

it.each(['generated', 'supplied', 'coincident'] as const)('uses original sensor occupancy alongside %s adjusted speed through native reopening', kind => {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Running, new Creator('Synthetic'));
  const rows = Array.from({ length: 3 }, (_, index) => ({ time: index * 2000, value: 120 + index }));
  const heart = Stream.fromSamples(DataHeartRate.type, rows);
  activity.addStream(heart);
  activity.addStream(Stream.fromSamples('Altitude', rows.map(row => ({ ...row, value: row.value + 100 }))));
  activity.addStream(Stream.fromSamples('Speed', rows.map(row => ({ time: row.time + 2000, value: 4,
    evidence: { interval: { direction: 'ending' as const, durationMs: 1000 } } }))));
  activity.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 2000 } } }))));

  if (kind === 'supplied') activity.addStream(Stream.fromSamples('Grade Adjusted Speed', rows.map(row => ({ time: row.time + 1000, value: 4 }))));
  else if (kind === 'coincident') activity.addStream(Stream.fromSamples(DataPower.type, rows.map(row => ({ time: row.time + 1000, value: 150 }))));

  captureImportedSensorFillTimes(activity, [0, 2000, 4000, 6000].map(time => new Date(time)));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const original = heart.getSamples(), raw = recordedGrid(heart), before = activity.toJSON();
  const expected = kind === 'generated' ? [120, null, 121, null, 122, null, 122] : [120, 120, 121, 121, 122, 122, 122];
  const wire = JSON.parse(JSON.stringify(before));
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Grade Adjusted Speed', DataHeartRate.type, 'Altitude'] } }));
  const reopened = EventImporterJSON.getActivityFromJSON(wire);

  for (const result of [activity, reopened, EventImporterJSON.getActivityFromJSON(reopened.toJSON()), selected, activity.clone()]) {
    expect(result.getStreamData(DataHeartRate.type)).toEqual(expected);
    expect(recordedGrid(result.getStream(DataHeartRate.type))).toEqual(raw);
    const stream = result.getStream(DataHeartRate.type);

    if (!isInternalStream(stream)) throw new Error('Expected native stream');
    expect(stream.getSamples()).toEqual(original);
    expect(result.generateTimeStream().getData().slice(1, 6).filter((value, index) => index % 2 === 0)).toEqual([1, 3, 5]);
  }

  expect(activity.toJSON()).toEqual(before);
});

it.each(['sample', 'replacement'] as const)('does not turn untouched calculated positions into sensor fill after a %s edit', edit => {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Running, new Creator('Synthetic'));
  const rows = Array.from({ length: 3 }, (_, index) => ({ time: index * 2000, value: 120 + index }));
  const heart = Stream.fromSamples(DataHeartRate.type, rows);
  activity.addStream(heart);
  activity.addStream(Stream.fromSamples('Speed', rows.map(row => ({ time: row.time + 2000, value: 4,
    evidence: { interval: { direction: 'ending' as const, durationMs: 1000 } } }))));
  activity.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 2000 } } }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const stream = activity.getStream('Grade Adjusted Speed');

  if (!isInternalStream(stream)) throw new Error('Expected native stream');
  const originals = stream.getSamples(), heartSamples = heart.getSamples();

  const change = () => {
    if (edit === 'sample') stream.updateSample(originals[1].id, 4.125);
    else stream.replaceSamples(originals.map((sample, index) => index === 1 ? { ...sample, value: 4.125 } : sample));
  };

  const before = activity.toJSON();

  expect(() => activity.editAndRecalculate(() => {
    change();
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(activity.toJSON()).toEqual(before);
  activity.editAndRecalculate(change);
  const wire = JSON.parse(JSON.stringify(activity.toJSON()));
  const reopened = EventImporterJSON.getActivityFromJSON(wire);
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Grade Adjusted Speed', DataHeartRate.type] } }));

  for (const result of [activity, reopened, EventImporterJSON.getActivityFromJSON(reopened.toJSON()), selected, activity.clone()]) {
    expect(result.getStreamData(DataHeartRate.type)).toEqual([120, null, 121, 121, 122, null, 122]);
    const adjusted = result.getStream('Grade Adjusted Speed'), hr = result.getStream(DataHeartRate.type);

    if (!isInternalStream(adjusted) || !isInternalStream(hr)) throw new Error('Expected native streams');
    expect(adjusted.getSamples().map(sample => sample.origin)).toEqual(['calculated', 'edited', 'calculated']);
    expect(hr.getSamples()).toEqual(heartSamples);
    expect(result.generateTimeStream().getData().filter((value, index) => index % 2 === 1)).toEqual([1, 3, 5]);
  }
});

function adjustedDisplayActivity(): Activity {
  const activity = new Activity(new Date(0), new Date(6000), ActivityTypes.Running, new Creator('Synthetic'));
  const rows = Array.from({ length: 3 }, (_, index) => ({ time: index * 2000, value: 120 + index }));
  activity.addStream(Stream.fromSamples(DataHeartRate.type, rows));
  activity.addStream(Stream.fromSamples('Speed', rows.map(row => ({ time: row.time + 2000, value: 4,
    evidence: { interval: { direction: 'ending' as const, durationMs: 1000 } } }))));
  activity.addStream(Stream.fromSamples('Grade Smooth', rows.map(row => ({ time: row.time, value: 0,
    evidence: { interval: { direction: 'starting' as const, durationMs: 2000 } } }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  return activity;
}

it('retains sparse calculated grid origins across repeated independent compatibility-index edits', () => {
  const activity = adjustedDisplayActivity(), type = 'Grade Adjusted Pace';
  const pace = activity.getStream(type);

  if (!isInternalStream(pace)) throw new Error('Expected library stream');
  expect(pace.hasNativeObservations()).toBe(false);
  expect(pace.getSamples().map(sample => sample.origin)).toEqual(['calculated', 'calculated', 'calculated']);
  expect(pace.toJSON({ format: 'native' }).recording?.calculatedGridEdits).toEqual([]);
  activity.editAndRecalculate(() => pace.setDataAtIndex(3, 275.5));
  activity.editAndRecalculate(() => pace.setDataAtIndex(5, 280));
  expect(pace.hasNativeObservations()).toBe(false);
  expect(pace.getSamples().map(sample => [sample.id, sample.time, sample.origin])).toEqual([[1, 1000, 'calculated'], [3, 3000, 'edited'], [5, 5000, 'edited']]);
  expect(pace.toJSON({ format: 'native' }).recording?.calculatedGridEdits).toEqual([3, 5]);
  expect(activity.getStreamData(DataHeartRate.type)).toEqual([120, null, 121, 121, 122, 122, 122]);
  const wire = JSON.parse(JSON.stringify(activity.toJSON()));
  const reopened = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: [type, DataHeartRate.type] } }));
  const restored = reopened.getStream(type);

  if (!isInternalStream(restored)) throw new Error('Expected library stream');
  expect(restored.getSamples()).toEqual(pace.getSamples());
  expect(reopened.getStreamData(DataHeartRate.type)).toEqual(activity.getStreamData(DataHeartRate.type));
  restored.setDataAtIndex(3, 300);
  expect(restored.getSamples().map(sample => sample.origin)).toEqual(['calculated', 'edited', 'edited']);
  restored.setData([100, 200]);
  expect(restored.toJSON({ format: 'native' }).recording?.calculatedGridEdits).toBeUndefined();
  expect(restored.getSamples().map(sample => sample.origin)).toEqual(['unknown', 'unknown']);
  const forged = JSON.parse(JSON.stringify(pace.toJSON({ format: 'native' })));
  forged.recording.calculatedGridEdits[1] = 999;
  expect(() => EventImporterJSON.getStreamFromJSON(forged)).toThrow('Invalid native JSON index');
});

it.each(['grid', 'sample', 'replacement'])('starts a new source recording before a second %s edit in the same batch', edit => {
  const type = 'Grade Adjusted Pace', original = adjustedDisplayActivity();
  const batch = original.clone(), sequential = original.clone();
  const values = [null, 251, null, 253, null, 255, null];
  const replace = (activity: Activity) => activity.getStream(type).setData(values);

  const change = (activity: Activity) => {
    const stream = activity.getStream(type);

    if (!isInternalStream(stream)) throw new Error('Expected library stream');

    if (edit === 'grid') stream.setDataAtIndex(3, 277);
    else if (edit === 'sample') stream.updateSample(3, 277);
    else stream.replaceSamples(stream.getSamples().map(row => row.id === 3 ? { ...row, value: 277 } : row));
  };

  const before = batch.toJSON();
  expect(() => batch.editAndRecalculate(() => {
    replace(batch);
    change(batch);
    throw new Error('cancel');
  })).toThrow('cancel');
  expect(batch.toJSON()).toEqual(before);
  batch.editAndRecalculate(() => {
    replace(batch);
    change(batch);
  });
  sequential.editAndRecalculate(() => replace(sequential));
  sequential.editAndRecalculate(() => change(sequential));

  const actual = batch.getStream(type), expected = sequential.getStream(type);

  if (!isInternalStream(actual) || !isInternalStream(expected)) throw new Error('Expected library stream');
  expect(actual.getSamples()).toEqual(expected.getSamples());
  expect(actual.getSamples().map(row => row.origin)).not.toContain('calculated');
  expect(batch.getStreamData(DataHeartRate.type)).toEqual(sequential.getStreamData(DataHeartRate.type));
  expect(EventImporterJSON.getActivityFromJSON(batch.toJSON()).getStreamData(DataHeartRate.type)).toEqual(batch.getStreamData(DataHeartRate.type));
});

it('retains the calculated origin of standalone grid clones and recordings and rejects contradictory ownership', () => {
  const activity = adjustedDisplayActivity(), type = 'Grade Adjusted Pace';
  const pace = activity.getStream(type);

  if (!isInternalStream(pace)) throw new Error('Expected library stream');

  for (const stream of [pace.clone(), EventImporterJSON.getStreamFromJSON(JSON.parse(JSON.stringify(pace.toJSON({ format: 'native' }))))]) {
    if (!isInternalStream(stream)) throw new Error('Expected library stream');
    const target = new Activity(new Date(0), new Date(6000), ActivityTypes.Running, new Creator('Test'));
    target.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 120 }, { time: 2000, value: 121 }, { time: 4000, value: 122 }]));
    target.addStream(stream);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(target);
    expect(stream.getSamples()).toEqual(pace.getSamples());
    expect(target.getStreamData(DataHeartRate.type)).toEqual([120, null, 121, null, 122, null, null]);
    expect(EventImporterJSON.getActivityFromJSON(target.toJSON()).getStreamData(DataHeartRate.type)).toEqual(target.getStreamData(DataHeartRate.type));
  }

  activity.editAndRecalculate(() => pace.setDataAtIndex(3, 277));
  const contradicted = JSON.parse(JSON.stringify(activity.toJSON()));
  contradicted.recording.calculationState.generatedStreams.push(type);
  expect(() => EventImporterJSON.getActivityFromJSON(contradicted)).toThrow('Edited native calculated grid cannot be a generated stream');
  expect(() => EventImporterJSON.getActivityFromJSON(contradicted, new ActivityParsingOptions({ streams: { includeTypes: [DataHeartRate.type] } }))).toThrow('Edited native calculated grid cannot be a generated stream');
  const impossible = JSON.parse(JSON.stringify(pace.toJSON({ format: 'native' })));
  impossible.recording.calculatedGridEdits = [1, 3, 5];
  impossible.recording.revision = 1;
  expect(() => EventImporterJSON.getStreamFromJSON(impossible)).toThrow('Invalid native calculated grid edits');
});

it('keeps stale native reopening and live recalculation on the same edited source fill clock', () => {
  const activity = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(adjustedDisplayActivity().toJSON())));
  const adjusted = activity.getStream('Grade Adjusted Speed');

  if (!(activity instanceof Activity) || !isInternalStream(adjusted)) throw new Error('Expected library activity');
  adjusted.updateSample(adjusted.getSamples()[1].id, 4.125);
  expect(activity.hasStaleCalculations()).toBe(true);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));

  if (!(reopened instanceof Activity)) throw new Error('Expected library activity');
  activity.recalculate();
  reopened.recalculate();
  expect(activity.getStreamData(DataHeartRate.type)).toEqual([120, null, 121, 121, 122, null, 122]);
  expect(reopened.getStreamData(DataHeartRate.type)).toEqual(activity.getStreamData(DataHeartRate.type));
});

it.each(['Heart Rate', 'Cadence', 'Stroke Rate'])('retains the applied fill clock for pending %s Date edits', type => {
  const activity = new Activity(new Date(0), new Date(10000), type === 'Stroke Rate' ? ActivityTypes.Rowing : ActivityTypes.Cycling, new Creator('Synthetic'));
  const samples = [0, 2000, 5000, 9000].map((time, index) => ({ time, value: 80 + index }));
  activity.addStream(Stream.fromSamples(type, samples));
  activity.recalculate();
  const proof = activity.getCalculationEvidence();

  const fillClock = (source: ReturnType<Activity['toJSON']>) => {
    if (!Array.isArray(source.streams)) throw new Error('Expected native streams');
    const fill = source.streams.find(stream => stream.role === 'source-context')?.sourceContext?.fillTimes;

    if (!fill) throw new Error('Expected retained fill clock');

    return fill;
  };

  const stable = activity.toJSON();
  expect(fillClock(stable).indices).toEqual([0, 2, 5, 9]);
  fillClock(stable).indices.push(11);
  expect(() => EventImporterJSON.getActivityFromJSON(stable)).toThrow('Invalid native JSON index');
  activity.endDate.setTime(6000);

  for (const historical of [false, true]) {
    const wire = activity.toJSON();

    if (historical) delete wire.recording!.calculationState!.pendingRecordingBounds;
    expect(fillClock(wire).indices).toEqual([0, 2, 5, 9]);

    for (const selection of [undefined, new ActivityParsingOptions({ streams: { includeTypes: [type] } }), new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } })]) {
      const read = EventImporterJSON.getActivityFromJSON(wire, selection);
      const again = EventImporterJSON.getActivityFromJSON(read.toJSON(), selection);

      expect(fillClock(read.toJSON()).indices).toEqual([0, 2, 5, 9]);
      expect(again.getCalculationEvidence?.()).toEqual(proof);
      expect(again.hasStaleCalculations?.()).toBe(true);

      if (again.hasStreamData(type)) {
        const stream = again.getStream(type);

        if (!isInternalStream(stream) || !hasNativeRecording(stream)) throw new Error('Expected native sensor');
        expect(stream.getSamples().map(({ time, value }) => ({ time, value }))).toEqual(samples);
        again.recalculate?.();
        const settled = EventImporterJSON.getActivityFromJSON(again.toJSON(), selection);
        expect(settled.hasStaleCalculations?.()).toBe(false);
        expect(settled.getCalculationEvidence?.()).toEqual(again.getCalculationEvidence?.());
      }
    }

    fillClock(wire).indices.push(11);
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native JSON index');
  }
});

it.each([[0.25, 10000.375, 10000], [0.75, 10000.5, 10001]])('validates a pending fractional fill clock against its original Date projection', (originFractionMs, end, duration) => {
  const activity = new Activity(new Date(0), new Date(duration), ActivityTypes.Cycling, new Creator('Synthetic'));
  setRecordingTimeline(activity, { originFractionMs, start: 0, end });
  activity.addStream(Stream.fromSamples(DataHeartRate.type, [{ time: 0, value: 100 }, { time: 9000, value: 110 }]));
  activity.recalculate();
  activity.endDate.setTime(6000);
  const wire = activity.toJSON();

  if (!Array.isArray(wire.streams)) throw new Error('Expected native streams');
  const fill = wire.streams.find(stream => stream.role === 'source-context')?.sourceContext?.fillTimes;

  if (!fill) throw new Error('Expected retained clock');
  fill.indices.push(11);

  if (duration === 10000) expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native JSON index');
  else expect(EventImporterJSON.getActivityFromJSON(wire).hasStaleCalculations?.()).toBe(true);
});

it('preserves ordinary structural native occupancy with a later invalid duplicate alongside a calculated cell', () => {
  const native = Stream.fromSamples('Temperature', [{ time: 1000, value: 15 }, { time: 1050, value: null, validity: 'invalid' },
    { time: 3000, value: 19, origin: 'calculated' }]);

  const structural = new Proxy(native, {
    has: (target, key) => key !== streamRead && Reflect.has(target, key),
    get: (target, key) => {
      if (!(key in target)) return undefined;
      // SAFETY: the proxy forwards existing stream members only.
      const value = target[key as keyof Stream];

      return value instanceof Function ? value.bind(target) : value;
    }
  });

  expect(sensorSourceGrid(structural)).toEqual([null, 15, null, null]);
  expect(sensorSourceGrid(structural)).toEqual(sensorSourceGrid(native));
});

it.each([
  { rows: [], observations: [], missing: undefined },
  { rows: [0, 1, 2], observations: [], missing: undefined },
  { rows: [0, 1, 2], observations: [0, 1, 2], missing: undefined },
  { rows: [-0, 0, 1, 1, 2, 3, 3], observations: [1, 1, 3], missing: [0, 2] },
  { rows: [-0, 0, 1, 2], observations: [0, 2], missing: [1] },
  { rows: [-2, 0, 2, 4], observations: [-1, 1, 3, 5], missing: [-2, 0, 2, 4] },
  { rows: [0, 1, 2, 3], observations: [0, 3, 1], missing: [2] },
  { rows: [0, 2, 1, 3], observations: [0, 1], missing: [2, 3] },
  { rows: [0, 1], observations: [NaN, 0], missing: [1] },
  { rows: [0, 1, Infinity], observations: [0, Infinity], missing: [1] },
  { rows: [0, 1, 2, 3], observations: [-Infinity, 0, 2, Infinity], missing: [1, 3] }
])('resolves ordered groups and uncertain tails for $rows and $observations', ({ rows, observations, missing }) => {
  const actual = omittedFitChartMeasurements(rows, observations);
  expect(actual).toStrictEqual(missing ? [{ times: missing }] : undefined);
  expect(actual).toStrictEqual(omittedMeasurements(rows, observations));
});
