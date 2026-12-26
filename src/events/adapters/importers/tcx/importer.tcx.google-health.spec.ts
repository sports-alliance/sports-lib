import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { SportsLib } from '../../../../index';
import { EventImporterTCX } from './importer.tcx';

function fixture(name: string) {
  const file = join(__dirname, '../../../../../samples/tcx/google-health', `${name}.tcx`);
  return new DOMParser().parseFromString(readFileSync(file, 'utf8'), 'application/xml');
}

describe.each([
  { name: 'SportsLib.importFromTCX', parse: SportsLib.importFromTCX },
  { name: 'EventImporterTCX.getFromXML', parse: EventImporterTCX.getFromXML.bind(EventImporterTCX) }
])('$name Google Health TCX examples', ({ parse }) => {
  async function importAndRestore(doc: Document) {
    const event = await parse(doc);
    const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(event.toJSON())));
    return [event, restored].map(result => {
      expect(result.getActivities()).toHaveLength(1);
      return result.getFirstActivity();
    });
  }

  it('rejects the lapless indoor export without disclosing its contents', async () => {
    await expect(parse(fixture('indoorTCX'))).rejects.toMatchObject({
      code: 'EVENT_EMPTY_ERROR',
      event: null,
      message: expect.not.stringMatching(/2026-06-07|Strength session|<Activity/)
    });
  });

  it.each(['first', 'last'])('rejects the whole ride with the lapless activity %s', async order => {
    const doc = fixture('gpsTCX');
    const activities = doc.getElementsByTagName('Activities')[0];
    const indoor = doc.importNode(fixture('indoorTCX').getElementsByTagName('Activity')[0], true);
    activities.insertBefore(indoor, order === 'first' ? activities.firstChild : null);

    await expect(parse(doc)).rejects.toMatchObject({ code: 'PARSING_LIB_ERROR', event: null });
  });

  it.each([true, false])('keeps the ride summary with track present = %s', async withTrack => {
    const doc = fixture('gpsTCX');
    if (!withTrack) {
      doc.getElementsByTagName('Lap')[0].removeChild(doc.getElementsByTagName('Track')[0]);
    }

    for (const ride of await importAndRestore(doc)) {
      expect(ride.getLaps()).toHaveLength(1);
      expect(ride.startDate).toEqual(new Date('2025-09-08T08:44:43+01:00'));
      expect(ride.getDuration()?.getValue()).toBe(1178);
      expect(ride.getDistance()?.getValue()).toBe(3147.752);

      for (const type of ['Latitude', 'Longitude', 'Heart Rate']) {
        expect(ride.hasStreamData(type)).toBe(withTrack);
      }
      if (withTrack) {
        expect(ride.getStreamData('Heart Rate').filter(Number.isFinite)).toEqual([112, 112]);
      }
    }
  });

  it('keeps both laps and their heart rate samples', async () => {
    for (const run of await importAndRestore(fixture('multiLapTCX'))) {
      expect(run.getLaps()).toHaveLength(2);
      expect(run.getStreamData('Heart Rate').filter(Number.isFinite)).toEqual([120, 140]);
    }
  });

  it('keeps mixed cadence, speed and power from the extension example', async () => {
    for (const run of await importAndRestore(fixture('extensionsTCX'))) {
      expect(run.getStreamData('Cadence')).toEqual([null, 85, 86]);
      expect(run.getAllStreams().filter(stream => stream.type === 'Cadence')).toHaveLength(1);
      expect(run.getStreamData('Speed')[1]).toBe(3.125);
      expect(run.getStreamData('Power')[1]).toBe(240);
    }
  });

  it('keeps the workout guide totals with only one GPS point', async () => {
    for (const run of await importAndRestore(fixture('workoutGuide'))) {
      expect(run.getDuration()?.getValue()).toBe(1800);
      expect(run.getDistance()?.getValue()).toBe(5000);
      expect(run.getStreamData('Latitude').filter(Number.isFinite)).toEqual([37.7749]);
      expect(run.getStreamData('Longitude').filter(Number.isFinite)).toEqual([-122.4194]);
    }
  });
});
