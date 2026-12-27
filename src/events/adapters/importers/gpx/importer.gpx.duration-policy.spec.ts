import { DOMParser } from '@xmldom/xmldom';
import { EventImporterGPX } from './importer.gpx';
import { DataDuration } from '../../../../data/data.duration';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { EventImporterJSON } from '../json/importer.json';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import type { ActivityInterface } from '../../../../activities/activity.interface';

describe('EventImporterGPX duration policy', () => {
  it('emits elapsed and active duration stats consistently', async () => {
    const gpxString = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx creator="test" version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
        <trk>
          <name>duration-policy</name>
          <trkseg>
            <trkpt lat="45.0" lon="9.0">
              <time>2026-01-01T10:00:00Z</time>
            </trkpt>
            <trkpt lat="45.1" lon="9.1">
              <time>2026-01-01T10:01:30Z</time>
            </trkpt>
          </trkseg>
        </trk>
      </gpx>`;

    const event = await EventImporterGPX.getFromString(gpxString, DOMParser);
    const activity = event.getFirstActivity();

    expect(activity.getStat(DataElapsedTime.type)?.getValue()).toBe(90);
    expect(activity.getDuration()?.getValue()).toBe(90);
    expect(activity.getStat(DataTimerTime.type)?.getValue()).toBe(90);
    expect(activity.getStat(DataDuration.type)?.getValue()).toBe(90);
    expect(activity.toJSON().recording?.elapsedDateStatTypes).toBeUndefined();
    const invalid = activity.toJSON();

    invalid.recording!.elapsedDateStatTypes = [DataTimerTime.type];
    expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow();
  });
});

const base = Date.parse('2026-01-01T10:00:00Z');

async function segmentedActivity(end = 12001, endFraction = '') {
  const point = (ms: number) => `<trkpt lat="45" lon="9"><time>${new Date(base + ms).toISOString().replace('Z', ms === end ? `${endFraction}Z` : 'Z')}</time></trkpt>`;
  const xml = `<gpx creator="test" version="1.1"><trk><type>running</type><trkseg>${point(0)}${point(1000)}</trkseg><trkseg>${point(2000)}${point(end)}</trkseg></trk></gpx>`;

  return (await EventImporterGPX.getFromString(xml, DOMParser)).getFirstActivity();
}

function moveEnd(activity: ActivityInterface, ms: number) {
  activity.endDate.setTime(base + ms);
  activity.recalculate!();
}

function reopen(activity: ActivityInterface, selected = false) {
  return EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())),
    selected ? new ActivityParsingOptions({ streams: { includeTypes: [DataLatitudeDegrees.type, DataLongitudeDegrees.type] } }) : undefined);
}

const dateFields = [DataElapsedTime.type, DataDuration.type, DataTimerTime.type];

it.each(['live', 'clone', 'wire', 'selected'])('keeps elapsed Date precision through pending %s changes and successive recalculations', async mode => {
  let activity = await segmentedActivity();

  expect(activity.toJSON().recording?.elapsedDateStatTypes).toEqual(dateFields);
  activity.endDate.setTime(base + 10501);

  if (mode === 'clone') activity = activity.clone!();

  if (mode === 'wire' || mode === 'selected') activity = reopen(activity, mode === 'selected');
  expect(activity.getTimer()?.getValue()).toBe(12.001);
  activity.recalculate!();
  expect(activity.getDuration()?.getValue()).toBe(10.501);
  expect(activity.getTimer()?.getValue()).toBe(10.501);
  expect(activity.getPause()?.getValue()).toBe(0);
  moveEnd(activity, 12001);
  expect(activity.getTimer()?.getValue()).toBe(12.001);
  expect(activity.getPause()?.getValue()).toBe(0);
});

it('separates direct elapsed authority from independent replacements and the fallback timer', async () => {
  const direct = await segmentedActivity(12000), fallback = await segmentedActivity(12000);

  fallback.removeStat(DataTimerTime.type);
  fallback.recalculate!();
  expect(fallback.getTimer()?.getValue()).toBe(direct.getTimer()?.getValue());
  expect(fallback.toJSON().recording?.elapsedDateStatTypes).toEqual(dateFields.slice(0, 2));
  direct.setDuration(new DataDuration(3.125));
  const restored = reopen(direct);
  moveEnd(restored, 10501);
  expect(restored.getDuration()?.getValue()).toBe(3.125);
  expect(restored.getTimer()?.getValue()).toBe(10.501);
  moveEnd(fallback, 10501);
  expect(fallback.getTimer()?.getValue()).toBe(10.5);
  restored.setTimer(new DataTimerTime(7));
  moveEnd(restored, 12001);
  expect(restored.getTimer()?.getValue()).toBe(7);
});

it('validates elapsed Date ownership and the actual applied window', async () => {
  const activity = await segmentedActivity();
  const json = () => JSON.parse(JSON.stringify(activity.toJSON()));
  const duplicate = json(), unknown = json(), independent = json(), inconsistent = json();

  duplicate.recording.elapsedDateStatTypes.push(DataTimerTime.type);
  unknown.recording.elapsedDateStatTypes[0] = 'Moving Time';
  independent.recording.generatedStatTypes = independent.recording.generatedStatTypes.filter((type: string) => type !== DataTimerTime.type);
  inconsistent.stats[DataTimerTime.type] = 12;

  for (const invalid of [duplicate, unknown, independent, inconsistent]) expect(() => EventImporterJSON.getActivityFromJSON(invalid)).toThrow();
  const legacy = json();
  delete legacy.recording.elapsedDateStatTypes;
  const older = EventImporterJSON.getActivityFromJSON(legacy);

  expect(older.getTimer()?.getValue()).toBe(12.001);
  moveEnd(older, 10501);
  expect(older.getTimer()?.getValue()).toBe(10.5);
  expect(() => activity.editAndRecalculate!(() => {
    activity.endDate.setTime(base + 10501);
    throw new Error('cancel');
  })).toThrow('cancel');
  expect(+activity.endDate).toBe(base + 12001);
  expect(activity.toJSON().recording?.elapsedDateStatTypes).toEqual(dateFields);
});


it('carries directly elapsed timing through a whole transfer and retires it after reconstruction', async () => {
  const donor = await segmentedActivity(), receiver = await segmentedActivity();
  receiver.setTimer(new DataTimerTime(7));
  receiver.transferStreamsFrom!(donor);
  expect(receiver.toJSON().recording?.elapsedDateStatTypes).toEqual(dateFields);
  const restored = reopen(receiver);
  moveEnd(restored, 10501);
  expect(restored.getTimer()?.getValue()).toBe(10.501);
  restored.cropPrecise!({ start: 1000, end: 10000 });
  expect(restored.toJSON().recording?.elapsedDateStatTypes).toBeUndefined();
  expect(reopen(restored).getTimer()?.getValue()).toBe(9);
});


it('retains the Date projection independently of the original sub-millisecond clock', async () => {
  const original = await segmentedActivity(12001, '25');
  const activity = reopen(original);

  expect(activity.getRecordingTimeline!().end).toBe(12001.25);
  expect(activity.getTimer()?.getValue()).toBe(12.001);
  moveEnd(activity, 10501);
  expect(activity.getTimer()?.getValue()).toBe(10.501);
  moveEnd(activity, 12001);
  expect(activity.getTimer()?.getValue()).toBe(12.001);
  expect(reopen(activity).getTimer()?.getValue()).toBe(12.001);
});
