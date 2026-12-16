import { DOMParser } from '@xmldom/xmldom';
import {
  ActivityParsingOptions,
  DataCadence,
  DataStore,
  DynamicDataLoader,
  EventImporterTCX,
  SportsLib
} from '../../../../index';

const tcx = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
const extension = 'http://www.garmin.com/xmlschemas/ActivityExtension/v2';
const time = (second: number) => `2024-01-01T00:00:${String(second).padStart(2, '0')}Z`;
const direct = (value: string | number) => `<Cadence>${value}</Cadence>`;
const run = (value: string | number) =>
  `<Extensions><ae:TPX><ae:RunCadence>${value}</ae:RunCadence></ae:TPX></Extensions>`;
const hr = '<HeartRateBpm><Value>120</Value></HeartRateBpm>';
const point = (second: number | null, fields: string) =>
  `<Trackpoint>${second === null ? '' : `<Time>${time(second)}</Time>`}${fields}</Trackpoint>`;
const lap = (points: string, start = 0, fields = '') =>
  `<Lap StartTime="${time(start)}"><Track>${points}</Track>${fields}</Lap>`;
const activity = (laps: string, sport = 'Running') => `<Activity Sport="${sport}">${laps}</Activity>`;
const document = (activities: string) =>
  new DOMParser().parseFromString(
    `<TrainingCenterDatabase xmlns="${tcx}" xmlns:t="${tcx}" xmlns:ae="${extension}" xmlns:other="urn:other">
      <Activities>${activities}</Activities></TrainingCenterDatabase>`,
    'application/xml'
  );
const samples = (fields: string[], sport = 'Running') =>
  document(activity(lap(fields.map((field, i) => point(i + 1, field)).join('')), sport));

describe('TCX trackpoint cadence', () => {
  it.each([
    ['SportsLib.importFromTCX', (doc: Document) => SportsLib.importFromTCX(doc)],
    ['EventImporterTCX.getFromXML', (doc: Document) => EventImporterTCX.getFromXML(doc)]
  ] as const)('retains the recorded readings and summaries through %s', async (_name, parse) => {
    const sensors = '<Speed>3.125</Speed><Watts>240</Watts>';
    const tpx = (fields: string) => `<Extensions><TPX xmlns="${extension}">${fields}</TPX></Extensions>`;
    const first = direct(85) + tpx(sensors);
    const second = tpx('<RunCadence>86</RunCadence>');
    const firstRun = tpx(sensors + '<RunCadence>85</RunCadence>');
    const control = await parse(samples([first, direct(86)]));
    for (const fields of [
      [first, second],
      [firstRun, direct(86)],
      [firstRun, second]
    ]) {
      const event = await parse(samples(fields));
      const leg = event.getFirstActivity();
      expect(leg.getStreamData('Cadence')).toEqual([null, 85, 86]);
      expect(leg.getStreamData('Speed')[1]).toBe(3.125);
      expect(leg.getStreamData('Power')[1]).toBe(240);
      expect(leg.getAllStreams().filter(stream => stream.type === 'Cadence')).toHaveLength(1);
      const json = event.toJSON();
      expect(json.activities[0].stats).toMatchObject({
        'Minimum Cadence': 85,
        'Maximum Cadence': 86,
        'Average Cadence': 86
      });
      expect(json.activities[0]).toEqual(control.toJSON().activities[0]);
      expect(json.stats['Average Cadence']).toBe(86);
      const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
      expect(restored.toJSON().activities[0].streams).toEqual(json.activities[0].streams);
      expect(restored.getStat('Average Cadence')?.getValue()).toBe(86);
    }
  });

  it('prefers direct values including zero and preserves a wrapped zero through JSON', async () => {
    const event = await SportsLib.importFromTCX(
      samples([direct(87) + run(86), direct(88) + run(88), direct(0) + run(86), run(0), direct(89) + run('bad')])
    );
    const json = event.toJSON();
    expect(json.activities[0].streams).toEqual([
      { type: 'Cadence', data: [null, 87, 88, 0, 0, 89] },
      { type: 'Time', data: [null, 1, 2, 3, 4, 5] }
    ]);
    const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
    expect(restored.getFirstActivity().getStreamData('Cadence')).toEqual([null, 87, 88, 0, 0, 89]);
  });

  it.each(['', ' ', 'n/a', '-1', 'Infinity', 'NaN', '1e999', '0x10', '<Value>70</Value>'])(
    'falls back for invalid direct %j and skips invalid values in either field',
    async bad => {
      const event = await SportsLib.importFromTCX(samples([direct(80), direct(bad) + run(86), direct(bad) + run(bad)]));
      expect(event.getFirstActivity().getStreamData('Cadence')).toEqual([null, 80, 86, null]);
    }
  );

  it('ignores unsupported paths, unrelated names and foreign namespaces', async () => {
    const event = await SportsLib.importFromTCX(
      samples([
        '',
        '<RunCadence>70</RunCadence>',
        '<OtherCadence>71</OtherCadence>',
        '<other:Cadence>72</other:Cadence>',
        '<Container><Cadence>73</Cadence></Container>',
        '<Extensions><ae:TPX><ae:Cadence>74</ae:Cadence></ae:TPX></Extensions>',
        '<ae:TPX><ae:RunCadence>75</ae:RunCadence></ae:TPX>',
        '<Extensions><ae:TPX><ae:AvgRunCadence>76</ae:AvgRunCadence></ae:TPX></Extensions>',
        '<Extensions><other:TPX><other:RunCadence>77</other:RunCadence></other:TPX></Extensions>',
        '<Extensions><ae:TPX><other:RunCadence>78</other:RunCadence></ae:TPX></Extensions>'
      ])
    );
    expect(event.getFirstActivity().hasStreamData('Cadence')).toBe(false);
    expect(event.getFirstActivity().getLaps()[0].getStat('Cadence')).toBeUndefined();
  });

  it('keeps gap filling and last recorded point per timestamp, ignoring untimed readings', async () => {
    const points = (field: (value: number) => string) =>
      point(null, direct(90)) +
      point(1, field(85)) +
      point(2, direct(86)) +
      point(2, field(87)) +
      point(3, '') +
      point(4, hr) +
      point(6, direct(88));
    const parse = async (xml: string) =>
      (await SportsLib.importFromTCX(document(activity(lap(xml))))).getFirstActivity();
    const leg = await parse(points(run));
    expect(leg.getStreamData('Cadence')).toEqual([null, 85, 87, null, 87, null, 88]);
    expect(leg.toJSON().streams).toEqual((await parse(points(direct))).toJSON().streams);
  });

  it('keeps stream order local to each activity and ignores untimed direct fields for ordering', async () => {
    const mixed = lap(point(1, hr + run(85)) + point(2, hr + direct(86)));
    const wrapped = lap(point(null, direct(99)) + point(4, hr + run(87)) + point(5, hr + run(88)), 3);
    const event = await SportsLib.importFromTCX(document(activity(mixed) + activity(wrapped)));
    const json = event.toJSON();
    const directOnly = await SportsLib.importFromTCX(samples([hr + direct(85), hr + direct(86)]));
    const wrappedOnly = await SportsLib.importFromTCX(samples([hr + run(87), hr + run(88)]));
    expect(json.activities[0].streams).toEqual(directOnly.toJSON().activities[0].streams);
    expect(json.activities[1].streams).toEqual(wrappedOnly.toJSON().activities[0].streams);
    for (const source of [event, SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)))]) {
      const [a, b] = source.getActivities();
      expect(a.getAllStreams().map(s => s.type)).toEqual(['Cadence', 'Heart Rate']);
      expect(b.getAllStreams().map(s => s.type)).toEqual(['Heart Rate', 'Cadence']);
      expect(a.getStreamData('Cadence')).toEqual([null, 85, 86]);
      expect(b.getStreamData('Cadence')).toEqual([null, 87, 88]);
      expect(source.toJSON().activities.map(leg => leg.streams)).toEqual(json.activities.map(leg => leg.streams));
    }
  });

  it.each(['', 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v1'])(
    'retains unscaled decimal readings in legacy documents with namespace %j',
    async namespace => {
      const xml = samples([direct(' 80.5 '), '<Extensions><TPX><RunCadence>8.25e1</RunCadence></TPX></Extensions>'])
        .toString()
        .split(tcx)
        .join(namespace);
      const event = await SportsLib.importFromTCX(new DOMParser().parseFromString(xml, 'application/xml'));
      expect(event.getFirstActivity().getStreamData('Cadence')).toEqual([null, 80.5, 82.5]);
    }
  );

  it.each(['Running', 'Biking', 'Swimming'])('alternates across laps and derives the %s average', async sport => {
    const laps =
      lap(point(1, '<t:Cadence>60</t:Cadence>') + point(2, run(70))) +
      lap(
        point(3, direct(80)) + point(4, '<t:Extensions><ae:TPX><RunCadence>90</RunCadence></ae:TPX></t:Extensions>'),
        2
      );
    const leg = (await SportsLib.importFromTCX(document(activity(laps, sport)))).getFirstActivity();
    const type = sport === 'Swimming' ? 'Stroke Rate' : 'Cadence';
    expect(leg.getAllStreams().map(s => s.type)).toEqual([type]);
    expect(leg.getStreamData(type)).toEqual([null, 60, 70, 80, 90]);
    expect(leg.getStat(`Average ${type}`)?.getValue()).toBe(75);
    expect(leg.getLaps()).toHaveLength(2);
    leg.getLaps().forEach(l => expect(l.getStat(type)).toBeUndefined());
  });

  it('preserves explicit lap cadence and LX average over the stream-derived average', async () => {
    const fields = direct(72) + '<Extensions><ae:LX><ae:AvgRunCadence>74</ae:AvgRunCadence></ae:LX></Extensions>';
    const xml = document(activity(lap(point(1, direct(85)) + point(2, run(86)), 0, fields)));
    const leg = (await SportsLib.importFromTCX(xml)).getFirstActivity();
    expect(leg.getStreamData('Cadence')).toEqual([null, 85, 86]);
    expect(leg.getLaps()[0].getStat('Cadence')?.getValue()).toBe(72);
    expect(leg.getLaps()[0].getStat('Average Cadence')?.getValue()).toBe(74);
    expect(leg.getStat('Average Cadence')?.getValue()).toBe(74);
  });

  it.each([
    { includeTypes: undefined, expected: ['Cadence', 'Heart Rate'] },
    { includeTypes: [], expected: ['Cadence', 'Heart Rate'] },
    { includeTypes: ['Cadence'], expected: ['Cadence'] },
    { includeTypes: ['Heart Rate'], expected: ['Heart Rate'] },
    { includeTypes: ['Stroke Rate'], expected: ['Stroke Rate'] }
  ])('returns exactly the requested streams for $includeTypes', async ({ includeTypes, expected }) => {
    const sport = expected.includes('Stroke Rate') ? 'Swimming' : 'Running';
    const options = new ActivityParsingOptions({ streams: { includeTypes } });
    const event = await SportsLib.importFromTCX(samples([hr + direct(85), hr + run(86)], sport), options);
    const leg = event.getFirstActivity();
    expect(leg.getAllStreams().map(s => s.type)).toEqual(expected);
    for (const type of expected) {
      expect(leg.getStreamData(type)).toEqual(type === 'Heart Rate' ? [null, 120, 120] : [null, 85, 86]);
    }
  });

  it('keeps the canonical numeric metric and rpm display', () => {
    expect(Object.keys(DataStore)).toContain('DataCadence');
    expect(DataStore.DataCadence).toBe(DataCadence);
    expect(DynamicDataLoader.getDataClassFromDataType('Cadence')).toBe(DataCadence);
    expect(DynamicDataLoader.getDataInstanceFromDataType('Cadence', 0).getValue()).toBe(0);
    const cadence = new DataCadence(85.6);
    expect(cadence.getValue()).toBe(85.6);
    expect(cadence.getUnit()).toBe('rpm');
    expect(cadence.getDisplayValue()).toBe(86);
    expect(cadence.toJSON()).toEqual({ Cadence: 85.6 });
  });
});
