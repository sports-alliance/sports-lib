import { DOMParser } from '@xmldom/xmldom';
import {
  ActivityParsingOptions,
  ActivityTypes,
  DataActivityTypes,
  EventImporterTCX,
  SportsLib
} from '../../../../index';
import type { EventInterface } from '../../../../index';

function activity(sport: string | null, track: 'hr' | 'gps' | 'none', minute = 0): string {
  const time = (second: number) => `2026-03-01T10:0${minute}:0${second}Z`;
  const position = '<Position><LatitudeDegrees>1</LatitudeDegrees><LongitudeDegrees>2</LongitudeDegrees></Position>';
  const point = (second: number, bpm: number) => `<Trackpoint><Time>${time(second)}</Time>
    ${track === 'gps' && second === 5 ? position : ''}
    <HeartRateBpm><Value>${bpm}</Value></HeartRateBpm></Trackpoint>`;
  return `<Activity ${sport === null ? '' : `Sport="${sport}"`}><Id>${time(0)}</Id>
    <Lap StartTime="${time(0)}"><TotalTimeSeconds>5</TotalTimeSeconds><DistanceMeters>10</DistanceMeters>
      ${track === 'none' ? '' : `<Track>${point(0, 120)}${point(2, 138)}${point(5, 160)}</Track>`}
    </Lap></Activity>`;
}

function documentWith(...activities: string[]) {
  return new DOMParser().parseFromString(
    `<TrainingCenterDatabase
    xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">
    <Activities>${activities.join('')}</Activities></TrainingCenterDatabase>`,
    'text/xml'
  );
}

function expectSports(event: EventInterface, expected: ActivityTypes[]) {
  const json = event.toJSON();
  expect(json.activities.map(a => a.type)).toEqual(expected);
  for (const result of [event, SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)))]) {
    expect(result.getActivities().map(a => a.type)).toEqual(expected);
    expect(result.getStat(DataActivityTypes.type)?.getValue()).toEqual(expected);
  }
}

describe('TCX indoor inference', () => {
  const preserveSport = new ActivityParsingOptions({ tcx: { inferIndoorWithoutPosition: false } });
  const inferIndoor = new ActivityParsingOptions({ tcx: { inferIndoorWithoutPosition: true } });

  describe.each(['hr', 'none'] as const)('track: %s', track => {
    it.each([
      ['Running', ActivityTypes.Running, ActivityTypes.IndoorRunning],
      ['Biking', ActivityTypes.Cycling, ActivityTypes.IndoorCycling],
      ['Rowing', ActivityTypes.Rowing, ActivityTypes.IndoorRowing]
    ] as const)('preserves %s without positions only when requested', async (sport, recorded, indoor) => {
      const xml = documentWith(activity(sport, track));
      const event = await SportsLib.importFromTCX(xml, preserveSport);
      expectSports(event, [recorded]);
      const defaultEvent = await SportsLib.importFromTCX(xml);
      expectSports(defaultEvent, [indoor]);
      expect(defaultEvent.getFirstActivity().isTrainer()).toBe(true);
      expectSports(await SportsLib.importFromTCX(xml, inferIndoor), [indoor]);

      const leg = event.getFirstActivity();
      expect(leg.isTrainer()).toBe(false);
      expect(leg.toJSON().trainer).toBe(false);
      expect(leg.startDate.toISOString()).toBe('2026-03-01T10:00:00.000Z');
      expect(leg.endDate.toISOString()).toBe('2026-03-01T10:00:05.000Z');
      expect(leg.getLaps()).toHaveLength(1);
      expect(leg.getDuration()?.getValue()).toBe(5);
      expect(leg.getDistance()?.getValue()).toBe(10);
      if (track === 'hr') {
        expect(leg.getStreamData('Heart Rate')).toEqual([120, null, 138, null, null, 160]);
      } else {
        expect(leg.hasStreamData('Heart Rate')).toBe(false);
      }
    });
  });

  it('uses each activity’s source positions even when only heart rate is requested', async () => {
    const xml = documentWith(
      activity('Running', 'gps'),
      activity('Biking', 'hr', 1),
      activity('Rowing', 'none', 2),
      activity('Biking', 'gps', 3)
    );
    const { Running, Cycling, Rowing, IndoorCycling, IndoorRowing } = ActivityTypes;
    const streams = { includeTypes: ['Heart Rate'] };
    const legacy = new ActivityParsingOptions({ streams });
    delete legacy.tcx;
    const event = await EventImporterTCX.getFromXML(xml, legacy);
    expectSports(event, [Running, IndoorCycling, IndoorRowing, Cycling]);
    expect(
      event
        .getFirstActivity()
        .getAllStreams()
        .map(s => s.type)
    ).toEqual(['Heart Rate']);

    const options = new ActivityParsingOptions({ streams, tcx: { inferIndoorWithoutPosition: false } });
    expectSports(await EventImporterTCX.getFromXML(xml, options), [Running, Cycling, Rowing, Cycling]);
  });

  it.each([
    [' running ', ActivityTypes.Running],
    ['trail_running', ActivityTypes.TrailRunning],
    ['Indoor Running', ActivityTypes.IndoorRunning],
    ['Indoor Cycling', ActivityTypes.IndoorCycling],
    ['Indoor Rowing', ActivityTypes.IndoorRowing],
    ['Other', ActivityTypes.Other],
    ['Outdoor run', ActivityTypes.unknown],
    [null, ActivityTypes.unknown]
  ] as const)('retains the resolved Sport=%p when inference is disabled', async (sport, expected) => {
    const event = await EventImporterTCX.getFromXML(documentWith(activity(sport, 'hr')), preserveSport);
    expectSports(event, [expected]);
  });
});
