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
const time = (second: number) => `2025-01-01T00:00:${String(second).padStart(2, '0')}Z`;
const direct = (value: string | number) => `<Cadence>${value}</Cadence>`;
const wrapped = (fields: string) => `<Extensions><TPX xmlns="${extension}">${fields}</TPX></Extensions>`;
const run = (value: string | number) => wrapped(`<RunCadence>${value}</RunCadence>`);
const hr = '<HeartRateBpm><Value>120</Value></HeartRateBpm>';
const point = (second: number | null, fields: string) =>
  `<Trackpoint>${second === null ? '' : `<Time>${time(second)}</Time>`}${fields}</Trackpoint>`;
const lap = (points: string, start = 0, summary = '') =>
  `<Lap StartTime="${time(start)}"><Track>${points}</Track>${summary}</Lap>`;
const activity = (laps: string, sport = 'Running') => `<Activity Sport="${sport}">${laps}</Activity>`;
const document = (activities: string, namespace = tcx) =>
  new DOMParser().parseFromString(
    `<TrainingCenterDatabase xmlns="${namespace}" xmlns:t="${tcx}" xmlns:ae="${extension}" xmlns:other="urn:other">
      <Activities>${activities}</Activities>
    </TrainingCenterDatabase>`,
    'application/xml'
  );
const samples = (fields: string[], sport = 'Running') =>
  document(activity(lap(fields.map((field, index) => point(index + 1, field)).join('')), sport));

describe('TCX trackpoint cadence', () => {
  it.each([
    ['SportsLib.importFromTCX', (doc: Document) => SportsLib.importFromTCX(doc)],
    ['EventImporterTCX.getFromXML', (doc: Document) => EventImporterTCX.getFromXML(doc)]
  ] as const)('preserves both recorded samples through %s and native JSON', async (_name, parse) => {
    const sensors = '<Speed>3.125</Speed><Watts>240</Watts>';
    const first = direct(85) + wrapped(sensors);
    const firstWrapped = wrapped(sensors + '<RunCadence>85</RunCadence>');
    const control = await parse(samples([first, direct(86)]));

    for (const fields of [
      [first, run(86)],
      [firstWrapped, direct(86)],
      [firstWrapped, run(86)]
    ]) {
      const event = await parse(samples(fields));
      const leg = event.getFirstActivity();
      expect(leg.getStreamData('Cadence')).toEqual([null, 85, 86]);
      expect(leg.getStreamData('Speed')[1]).toBe(3.125);
      expect(leg.getStreamData('Power')[1]).toBe(240);
      const json = event.toJSON();
      expect(leg.getAllStreams().filter(s => s.type === 'Cadence')).toHaveLength(1);
      expect(json.activities[0].stats).toMatchObject({
        'Minimum Cadence': 85,
        'Maximum Cadence': 86
      });
      expect(json.activities[0].stats['Average Cadence']).toBeUndefined();
      expect(event.toJSON({ format: 'legacy' }).activities[0]).toEqual(control.toJSON({ format: 'legacy' }).activities[0]);
      const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
      expect(restored.toJSON().activities[0].streams).toEqual(json.activities[0].streams);
      expect(restored.getStat('Average Cadence')).toBeUndefined();
    }
  });

  it('uses one reading per point, including direct and wrapped zeros', async () => {
    const event = await SportsLib.importFromTCX(
      samples([direct(87) + run(86), direct(88) + run(88), direct(0) + run(86), run(0), direct(89) + run('bad')])
    );
    const json = event.toJSON();
    const readings = [null, 87, 88, 0, 0, 89];
    expect(event.toJSON({ format: 'legacy' }).activities[0].streams).toContainEqual({ type: 'Cadence', data: readings });
    const restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
    expect(restored.getFirstActivity().getStreamData('Cadence')).toEqual(readings);
    expect(restored.toJSON().activities[0].stats).toEqual(json.activities[0].stats);
  });

  it.each(['', '  ', 'n/a', '-1', 'Infinity', 'NaN', '1e999', '0x10', '<Value>1</Value>'])(
    'treats %j as missing in either field',
    async value => {
      const event = await SportsLib.importFromTCX(
        samples([direct(85), direct(value) + run(86), direct(value) + run(value)])
      );
      expect(event.getFirstActivity().getStreamData('Cadence')).toEqual([null, 85, 86, null]);
    }
  );

  it('ignores missing, nested, unwrapped, vendor and foreign fields', async () => {
    const event = await SportsLib.importFromTCX(
      samples([
        '',
        '<RunCadence>70</RunCadence>',
        '<OtherCadence>71</OtherCadence>',
        '<other:Cadence>72</other:Cadence>',
        '<Container><Cadence>73</Cadence></Container>',
        '<ae:TPX><ae:RunCadence>74</ae:RunCadence></ae:TPX>',
        wrapped('<Cadence>75</Cadence>'),
        wrapped('<AvgRunCadence>76</AvgRunCadence>'),
        wrapped('<other:RunCadence>77</other:RunCadence>'),
        '<Extensions><other:TPX><other:RunCadence>78</other:RunCadence></other:TPX></Extensions>',
        wrapped('<Container><RunCadence>79</RunCadence></Container>')
      ])
    );
    const leg = event.getFirstActivity();
    expect(leg.hasStreamData('Cadence')).toBe(false);
    expect(leg.getLaps()[0].getStat('Cadence')).toBeUndefined();
  });

  it.each(['', 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v1', tcx])(
    'retains unscaled decimal readings in namespace %j',
    async namespace => {
      const points =
        point(1, direct(' 80.5 ')) + point(2, '<Extensions><TPX><RunCadence>8.25e1</RunCadence></TPX></Extensions>');
      const event = await SportsLib.importFromTCX(document(activity(lap(points)), namespace));
      expect(event.getFirstActivity().getStreamData('Cadence')).toEqual([null, 80.5, 82.5]);
    }
  );

  it('retains the last reading at a repeated time and the usual gaps between samples', async () => {
    const parse = async (field: typeof direct) => {
      const points =
        point(null, direct(99)) +
        point(1, field(85)) +
        point(2, direct(86)) +
        point(2, field(87)) +
        point(3, '') +
        point(4, hr) +
        point(6, direct(88));
      return (await SportsLib.importFromTCX(document(activity(lap(points))))).getFirstActivity();
    };
    const mixed = await parse(run);
    expect(mixed.getStreamData('Cadence')).toEqual([null, 85, 87, null, 87, null, 88]);
    expect(mixed.toJSON({ format: 'legacy' }).streams).toEqual((await parse(direct)).toJSON({ format: 'legacy' }).streams);
  });

  it.each(['', '<Time>bad-time</Time>'])(
    'keeps direct cadence before heart rate even without a usable timestamp (%s)',
    async timeField => {
      const fields = '<TotalTimeSeconds>2</TotalTimeSeconds><DistanceMeters>1</DistanceMeters>';
      const track = point(null, timeField + direct(85) + hr);
      const event = await SportsLib.importFromTCX(document(activity(lap(track, 0, fields))));
      const json = JSON.parse(JSON.stringify(event.toJSON()));
      const restored = SportsLib.importFromJSON(json);

      for (const result of [event.toJSON({ format: 'legacy' }), restored.toJSON({ format: 'legacy' })]) {
        const streams = result.activities[0].streams;

        if (!Array.isArray(streams)) throw new Error('Expected legacy stream array');
        expect(streams.slice(0, 2)).toEqual([
          { type: 'Cadence', data: [null, null, null] },
          { type: 'Heart Rate', data: [null, null, null] }
        ]);
      }
    }
  );

  it('keeps the original stream order per activity using valid direct fields', async () => {
    const mixed = activity(lap(point(1, hr + run(85)) + point(2, hr + direct(86))));
    const wrappedOnly = activity(lap(point(4, hr + run(85)) + point(5, hr + direct(' ') + run(86)), 3));
    const directOnly = activity(lap(point(7, hr + direct(85)) + point(8, hr + direct(86)), 6));
    const untimedDirect = activity(lap(point(null, direct(97)) + point(10, hr + run(85)) + point(11, hr + run(86)), 9));
    const event = await SportsLib.importFromTCX(document(mixed + wrappedOnly + directOnly + untimedDirect));
    const json = event.toJSON();
    for (const source of [event, SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)))]) {
      const legs = source.getActivities();
      expect(legs.map(leg => leg.getAllStreams().map(s => s.type))).toEqual([
        ['Cadence', 'Heart Rate'],
        ['Heart Rate', 'Cadence'],
        ['Cadence', 'Heart Rate'],
        ['Cadence', 'Heart Rate']
      ]);
      for (const leg of legs) {
        expect(leg.getStreamData('Cadence')).toEqual([null, 85, 86]);
        expect(leg.getStreamData('Heart Rate')).toEqual([null, 120, 120]);
      }
      expect(source.toJSON().activities.map(a => a.streams)).toEqual(json.activities.map(a => a.streams));
    }
  });

  it.each(['Running', 'Biking', 'Swimming'])('alternates fields across %s laps', async sport => {
    const first = lap(
      point(1, '<t:Cadence>60</t:Cadence>') +
        point(2, '<t:Extensions><ae:TPX><ae:RunCadence>70</ae:RunCadence></ae:TPX></t:Extensions>')
    );
    const second = lap(
      point(3, direct(80)) + point(4, '<Extensions><ae:TPX><RunCadence>90</RunCadence></ae:TPX></Extensions>'),
      2
    );
    const event = await SportsLib.importFromTCX(document(activity(first + second, sport)));
    const leg = event.getFirstActivity();
    const type = sport === 'Swimming' ? 'Stroke Rate' : 'Cadence';
    expect(leg.getAllStreams().map(s => s.type)).toEqual([type]);
    expect(leg.getStreamData(type)).toEqual([null, 60, 70, 80, 90]);
    // The recorded terminal value remains an extremum without a duration weight.
    expect(leg.getStat(`Average ${type}`)?.getValue()).toBe(70);
    expect(leg.getLaps()).toHaveLength(2);
    for (const recordedLap of leg.getLaps()) expect(recordedLap.getStat(type)).toBeUndefined();
  });

  it('preserves recorded lap cadence, LX average, distance and timing', async () => {
    const summary =
      '<DistanceMeters>8</DistanceMeters><TotalTimeSeconds>2</TotalTimeSeconds>' +
      direct(72) +
      '<Extensions><ae:LX><ae:AvgRunCadence>74</ae:AvgRunCadence></ae:LX></Extensions>';
    const points = point(1, direct(85)) + point(2, run(86));
    const event = await SportsLib.importFromTCX(document(activity(lap(points, 0, summary))));
    const leg = event.getFirstActivity();
    expect(leg.getStreamData('Cadence')).toEqual([null, 85, 86]);
    expect(leg.getLaps()[0].getStat('Cadence')?.getValue()).toBe(72);
    expect(leg.getLaps()[0].getStat('Average Cadence')?.getValue()).toBe(74);
    expect(leg.getStat('Average Cadence')?.getValue()).toBe(74);
    expect(leg.getDuration()?.getValue()).toBe(2);
    expect(leg.getDistance()?.getValue()).toBe(8);
  });

  it.each([
    { includeTypes: undefined, expected: ['Cadence', 'Heart Rate'] },
    { includeTypes: [], expected: ['Cadence', 'Heart Rate'] },
    { includeTypes: ['Cadence'], expected: ['Cadence'] },
    { includeTypes: ['Heart Rate'], expected: ['Heart Rate'] },
    { includeTypes: ['Stroke Rate'], expected: ['Stroke Rate'] }
  ])('respects includeTypes $includeTypes', async ({ includeTypes, expected }) => {
    const options = new ActivityParsingOptions({ streams: { includeTypes } });
    const sport = expected.includes('Stroke Rate') ? 'Swimming' : 'Running';
    const event = await SportsLib.importFromTCX(samples([hr + direct(85), hr + run(86)], sport), options);
    const leg = event.getFirstActivity();
    expect(leg.getAllStreams().map(s => s.type)).toEqual(expected);
    for (const type of expected) {
      expect(leg.getStreamData(type)).toEqual(type === 'Heart Rate' ? [null, 120, 120] : [null, 85, 86]);
    }
  });

  it('rejects unknown stream types', async () => {
    const options = new ActivityParsingOptions({ streams: { includeTypes: ['RunCadence'] } });
    await expect(SportsLib.importFromTCX(samples([run(86)]), options)).rejects.toThrow('Unknown stream includeTypes');
  });

  it('retains the canonical numeric Cadence contract', () => {
    expect(Object.values(DataStore)).toContain(DataCadence);
    expect(DataStore.DataCadence).toBe(DataCadence);
    expect(DynamicDataLoader.getDataClassFromDataType('Cadence')).toBe(DataCadence);
    const sample = DynamicDataLoader.getDataInstanceFromDataType('Cadence', 85.6);
    expect(sample.getValue()).toBe(85.6);
    expect(sample.getUnit()).toBe('rpm');
    expect(sample.getDisplayValue()).toBe(86);
    expect(sample.toJSON()).toEqual({ Cadence: 85.6 });
  });
});
