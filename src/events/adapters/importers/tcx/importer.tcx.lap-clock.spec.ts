import { DOMParser } from '@xmldom/xmldom';
import { Activity } from '../../../../activities/activity';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { recordingRowBounds } from '../../../../activities/activity-recording-timeline';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { isNativeStream } from '../../../../streams/stream-views';
import { DataTimerTime } from '../../../../data/data.timer-time';
import { EventImporterJSON } from '../json/importer.json';
import { EventImporterTCX } from './importer.tcx';

const base = Date.UTC(2026, 0, 1, 10);
const at = (milliseconds: number) => new Date(base + milliseconds).toISOString();
const lap = (start: string, timer: string, track = '') => `<Lap StartTime="${start}"><TotalTimeSeconds>${timer}</TotalTimeSeconds>${track}</Lap>`;
const point = (time: string) => `<Trackpoint><Time>${time}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint>`;
const track = (...points: string[]) => `<Track>${points.join('')}</Track>`;

async function activity(laps: string[], includeTypes?: string[]): Promise<Activity> {
  const xml = `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking">${laps.join('')}</Activity></Activities></TrainingCenterDatabase>`;
  const options = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes } });
  const event = await EventImporterTCX.getFromXML(new DOMParser().parseFromString(xml, 'application/xml'), options);
  const a = event.getFirstActivity();

  if (!(a instanceof Activity)) throw new Error('Expected native activity');

  return a;
}

it.each([[10000, '1.9999999999999998', 12000], [1000000, '99.99999999999999', 1100000]] as const)('uses the represented final boundary after a %s ms offset', async (offset, timer, end) => {
  const a = await activity([lap(at(0), String(offset / 1000)), lap(at(offset), timer)]);
  const rows = a.getLaps();

  expect(+a.endDate).toBe(base + end);
  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end });
  expect(rows.map(row => +row.endDate - base)).toEqual([offset, end]);
  expect(rows.map(row => recordingRowBounds(a, row))).toEqual([{ start: 0, end: offset }, { start: offset, end }]);
  expect(rows[1].getStat(DataTimerTime.type)?.getValue()).toBe(Number(timer));
  expect(rows[1].getStat(DataElapsedTime.type)?.getValue()).toBe(Number(timer));
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(+reopened.endDate).toBe(base + end);
  expect(reopened.getRecordingTimeline?.()).toEqual(a.getRecordingTimeline());
  expect(reopened.getLaps().map(row => recordingRowBounds(reopened, row))).toEqual(rows.map(row => recordingRowBounds(a, row)));
});

it.each([undefined, [DataHeartRate.type]])('keeps an interior carry and subsequent track-derived start consistent (%p)', async selection => {
  const a = await activity([
    lap(at(0), '10', track(point(at(0)), point(at(10000)))),
    lap(at(10000), '1.9999999999999998', track(point(at(10000)), point(at(11900)))),
    lap(at(11999), '3', track(point(at(12001)), point(at(14900))))
  ], selection);

  const rows = a.getLaps();

  expect(rows.map(row => [+row.startDate - base, +row.endDate - base])).toEqual([[0, 10000], [10000, 12000], [12001, 15001]]);
  expect(rows.map(row => recordingRowBounds(a, row))).toEqual([{ start: 0, end: 10000 }, { start: 10000, end: 12000 }, { start: 12001, end: 15001 }]);
  expect(rows[1].getStat(DataTimerTime.type)?.getValue()).toBe(1.9999999999999998);
  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end: 15001 });
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getLaps().map(row => recordingRowBounds(restored, row))).toEqual(rows.map(row => recordingRowBounds(a, row)));
  a.cropPrecise({ start: 1000, end: 15001 });
  expect(a.getLaps().map(row => recordingRowBounds(a, row))).toEqual([{ start: 0, end: 9000 }, { start: 9000, end: 11000 }, { start: 11001, end: 14001 }]);
  expect(a.getLaps()[1].getStat(DataTimerTime.type)?.getValue()).toBe(1.9999999999999998);
});

it.each([['1.999999', 11999.999], ['2', 12000], ['2.000001', 12000.001]] as const)('retains a genuine boundary near a whole millisecond (%s)', async (timer, end) => {
  const a = await activity([lap(at(0), '10'), lap(at(10000), timer)]);

  expect(+a.endDate).toBe(base + Math.floor(end));
  expect(a.getRecordingTimeline().end).toBe(end);
  expect(recordingRowBounds(a, a.getLaps()[1])).toEqual({ start: 10000, end });
  expect(a.getLaps()[1].getStat(DataElapsedTime.type)?.getValue()).toBe(Number(timer));
});

it('retains a carried integral interior endpoint when the activity ends in the same Date millisecond', async () => {
  const a = await activity([lap(at(0), '10'), lap(at(10000), '1.9999999999999998'), lap(at(12000), '0.00025')]);

  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end: 12000.25 });
  expect(a.getLaps().map(row => recordingRowBounds(a, row))).toEqual([
    { start: 0, end: 10000 }, { start: 10000, end: 12000 }, { start: 12000, end: 12000.25 }
  ]);
  expect(a.getLaps().map(row => +row.endDate - base)).toEqual([10000, 12000, 12000]);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  expect(restored.getRecordingTimeline?.()).toEqual(a.getRecordingTimeline());
  expect(restored.getLaps().map(row => recordingRowBounds(restored, row))).toEqual(a.getLaps().map(row => recordingRowBounds(a, row)));
});

it.each([['1.999999999999998', 11999.999999999998], ['2.000000000000002', 12000.000000000002]] as const)('keeps the represented boundary adjacent to an integral millisecond (%s)', async (timer, end) => {
  const a = await activity([lap(at(0), '10'), lap(at(10000), timer)]);

  expect(a.getRecordingTimeline().end).toBe(end);
  expect(+a.endDate).toBe(base + Math.floor(end));
  expect(a.getLaps()[1].getStat(DataTimerTime.type)?.getValue()).toBe(Number(timer));
});

it('retains an unshifted nearly integral endpoint on the original local clock', async () => {
  const a = await activity([lap(at(0), '1.9999999999999998')]);

  expect(+a.endDate).toBe(base + 1999);
  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end: 1999.9999999999998 });
  expect(a.getLaps()[0].getStat(DataTimerTime.type)?.getValue()).toBe(1.9999999999999998);
});

it('retains the original track-defined boundary and shorter timer when the endpoint carries', async () => {
  const endPoint = '2026-01-01T10:00:11.9999999999999998Z';
  const a = await activity([lap(at(0), '10'), lap(at(10000), '1', track(point(at(10000)), point(endPoint)))], [DataHeartRate.type]);
  const last = a.getLaps()[1];
  const heart = a.getStream(DataHeartRate.type);

  if (!isNativeStream(heart)) throw new Error('Expected native TCX observations');
  expect(+a.endDate).toBe(base + 12000);
  expect(recordingRowBounds(a, last)).toEqual({ start: 10000, end: 12000 });
  expect(last.getStat(DataTimerTime.type)?.getValue()).toBe(1);
  expect(last.getStat(DataElapsedTime.type)?.getValue()).toBe(1.9999999999999998);
  expect(last.getPause()?.getValue()).toBe(0.9999999999999998);
  expect(heart.getSamples().map(sample => sample.time)).toEqual([10000, 12000]);
});

it('uses the original preceding endpoint when the next source start lies inside the projected Date carry', async () => {
  const next = '2026-01-01T10:00:11.9999999999999999Z';
  const a = await activity([lap(at(0), '10'), lap(at(10000), '1.9999999999999998'), lap(next, '1', track(point(at(12100)), point(at(12800))))]);

  expect(a.getLaps().map(row => recordingRowBounds(a, row))).toEqual([
    { start: 0, end: 10000 }, { start: 10000, end: 12000 }, { start: 12000, end: 13000 }
  ]);
  expect(+a.getLaps()[2].startDate).toBe(base + 12000);
});

it.each(['-1', '0'])('retains the existing protection for an empty final lap with a %s-second timer', async timer => {
  const a = await activity([lap(at(0), '10'), lap(at(11000), timer)]);

  expect(+a.endDate).toBe(base + 11000);
  expect(a.getRecordingTimeline().end).toBe(11000);
  expect(a.getLaps()).toHaveLength(1);
  expect(a.getTimer()?.getValue()).toBe(10);
});

it('still rejects a contradictory native Date and precise activity clock', async () => {
  const a = await activity([lap(at(0), '10'), lap(at(10000), '1.9999999999999998')]);
  const json = JSON.parse(JSON.stringify(a.toJSON()));

  json.endDate -= 1;
  expect(() => EventImporterJSON.getActivityFromJSON(json)).toThrow('Invalid recording timeline');
});

it('keeps existing clock inheritance on an uncarried integer lap', async () => {
  const a = await activity([lap(at(0), '10'), lap(at(10000), '2'), lap(at(12000), '0.00025')]);

  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end: 12000.25 });
  expect(recordingRowBounds(a, a.getLaps()[1])).toEqual({ start: 10000, end: 12000.25 });
  expect(+a.getLaps()[1].endDate).toBe(base + 12000);
  expect(a.getLaps()[1].getStat(DataTimerTime.type)?.getValue()).toBe(2);
});

// A direct Date edit invalidates the activity-relative row association.
it.each([[10000, '1.9999999999999998', 2000], [1000000, '99.99999999999999', 100000]] as const)('retains a carried end after the activity Date changes (%s ms offset)', async (offset, timer, duration) => {
  const a = await activity([lap(at(0), String(offset / 1000)), lap(at(offset), timer)]);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const edited of [a, reopened]) {
    const row = edited.getLaps()[1];

    edited.startDate = row.startDate;
    expect(recordingRowBounds(edited, row)).toEqual({ start: 0, end: duration });
  }
});

it('retains a carried fractional start after the activity Date changes', async () => {
  const next = '2026-01-01T10:00:11.9999999999999999Z';
  const a = await activity([lap(at(0), '10'), lap(at(10000), '1.9999999999999998'), lap(next, '1', track(point(at(12100)), point(at(12800))))]);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));

  for (const edited of [a, reopened]) {
    const row = edited.getLaps()[2];

    edited.startDate = row.startDate;
    expect(recordingRowBounds(edited, row)).toEqual({ start: 0, end: 1000 });
  }
});

it('keeps uncarried integer-lap clock inheritance under heart-rate selection', async () => {
  const a = await activity([lap(at(0), '10', track(point(at(0)))), lap(at(10000), '2', track(point(at(10000)))), lap(at(12000), '0.00025', track(point(at(12000))))], [DataHeartRate.type]);

  expect(a.getRecordingTimeline()).toEqual({ originFractionMs: 0, start: 0, end: 12000.25 });
  expect(recordingRowBounds(a, a.getLaps()[1])).toEqual({ start: 10000, end: 12000.25 });
  expect(a.getLaps()[1].getStat(DataTimerTime.type)?.getValue()).toBe(2);
});
