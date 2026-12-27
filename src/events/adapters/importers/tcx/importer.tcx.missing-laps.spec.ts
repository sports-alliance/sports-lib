import { DOMParser } from '@xmldom/xmldom';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { DataActiveLap } from '../../../../data/data-active-lap';
import { DataElapsedTime } from '../../../../data/data.elapsed-time';
import { EmptyEventLibError } from '../../../../errors/empty-event-sports-libs.error';
import { ParsingEventLibError } from '../../../../errors/parsing-event-lib.error';
import { SportsLib } from '../../../../index';
import { EventInterface } from '../../../event.interface';
import { EventImporterTCX } from './importer.tcx';

const tcxV1 = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v1';
const tcxV2 = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
const document = (activities: string, namespace = tcxV2) =>
  new DOMParser().parseFromString(
    `<TrainingCenterDatabase xmlns="${namespace}">
      <Activities>${activities}</Activities>
    </TrainingCenterDatabase>`,
    'application/xml'
  );
const lapless = `<Activity Sport="Other">
  <Id>2030-04-05T06:07:08Z</Id><Notes>private-notes</Notes><Creator><Name>private-device</Name></Creator>
</Activity>`;
const start = '2026-01-01T10:00:00Z';
const next = '2026-01-01T10:01:00Z';
const activity = (laps: string) => `<Activity Sport="Biking">${laps}</Activity>`;
const lap = (time: string, seconds: number, metres: number, track = '') =>
  `<Lap StartTime="${time}"><TotalTimeSeconds>${seconds}</TotalTimeSeconds>
    <DistanceMeters>${metres}</DistanceMeters>${track}</Lap>`;
const summary = lap(start, 60, 125);
const prefixedSummary = `<tcx:Lap xmlns:tcx="${tcxV2}" StartTime="${start}">
  <TotalTimeSeconds>60</TotalTimeSeconds><DistanceMeters>125</DistanceMeters>
</tcx:Lap>`;
const tracked = lap(
  next,
  30,
  75,
  `<Track><Trackpoint>
  <Time>${next}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm>
</Trackpoint></Track>`
);
const vendorLap = `<Lap xmlns="urn:vendor" StartTime="${start}">
  <TotalTimeSeconds>30</TotalTimeSeconds><DistanceMeters>75</DistanceMeters>
  <Track><Trackpoint><Time>${start}</Time><HeartRateBpm><Value>120</Value></HeartRateBpm></Trackpoint></Track>
</Lap>`;
const vendorExtension = `<Extensions>${vendorLap}</Extensions>`;

function originalAndRestored(event: EventInterface) {
  return [event, SportsLib.importFromJSON(JSON.parse(JSON.stringify(event.toJSON())))];
}

describe.each([
  { name: 'SportsLib.importFromTCX', parse: SportsLib.importFromTCX },
  { name: 'EventImporterTCX.getFromXML', parse: EventImporterTCX.getFromXML.bind(EventImporterTCX) }
])('$name source laps', ({ parse }) => {
  it.each([
    ['one lapless activity', lapless],
    ['two lapless activities', lapless + lapless],
    ['a vendor lap inside Extensions', activity(vendorExtension)],
    ['a TCX lap inside Extensions', activity(`<Extensions>${summary}</Extensions>`)],
    ['a direct vendor lap', activity(vendorLap)],
    ['a v1 lap in a v2 activity', activity(`<Lap xmlns="${tcxV1}"/>`)],
    ['an activity and lap in a foreign namespace', `<Activity xmlns="urn:vendor">${summary}</Activity>`],
    ['a track outside a lap', activity('<Track/>')]
  ])('rejects %s as empty', async (_, activities) => {
    const result = parse(document(activities));
    await expect(result).rejects.toBeInstanceOf(EmptyEventLibError);
    await expect(result).rejects.toMatchObject({
      code: 'EVENT_EMPTY_ERROR',
      event: null,
      message: expect.not.stringMatching(/2030-04-05|private-notes|private-device|<Activity/)
    });
  });

  it.each([
    ['first', lapless + activity(tracked)],
    ['last', activity(tracked) + lapless],
    ['between two valid legs', activity(summary) + lapless + activity(tracked)],
    ['after a summary', activity(summary) + lapless],
    ['before a prefixed summary', lapless + activity(prefixedSummary)],
    ['after a prefixed summary', activity(prefixedSummary) + lapless],
    ['a vendor extension before a valid leg', activity(vendorExtension) + activity(summary)],
    ['a vendor extension after a valid leg', activity(summary) + activity(vendorExtension)],
    ['after a zero-duration lap', activity(lap(start, 0, 0)) + lapless]
  ])('rejects the whole file when the lapless leg is %s', async (_, activities) => {
    const result = parse(document(activities));
    await expect(result).rejects.toBeInstanceOf(ParsingEventLibError);
    await expect(result).rejects.toMatchObject({
      code: 'PARSING_LIB_ERROR',
      event: null,
      message: expect.not.stringMatching(/2030-04-05|private-notes|private-device|<Activity/)
    });
  });

  it('validates stream selection before checking for laps', async () => {
    const options = new ActivityParsingOptions({ streams: { includeTypes: ['invalid-stream'] } });
    await expect(parse(document(lapless), options)).rejects.toBeInstanceOf(ParsingEventLibError);
  });

  it.each([
    { name: 'no track', source: summary, distance: 125 },
    { name: 'a TCX-prefixed lap', source: prefixedSummary, distance: 125 },
    { name: 'a vendor lap and its samples in Extensions', source: summary + vendorExtension, distance: 125 },
    { name: 'an empty track', source: lap(start, 60, 125, '<Track/>'), distance: 125 },
    { name: 'zero distance', source: lap(start, 60, 0), distance: 0 },
    { name: 'a trailing zero-duration lap', source: summary + lap(next, 0, 0), distance: 125 }
  ])('keeps a timed summary with $name', async ({ source, distance }) => {
    const event = await parse(document(activity(source)));
    for (const result of originalAndRestored(event)) {
      expect(result.getActivities()).toHaveLength(1);
      const leg = result.getFirstActivity();
      expect(leg.getLaps()).toHaveLength(1);
      for (const target of [leg, leg.getLaps()[0]]) {
        expect(target.startDate).toEqual(new Date(start));
        expect(target.endDate).toEqual(new Date(next));
        expect(target.getDuration()?.getValue()).toBe(60);
        expect(target.getTimer()?.getValue()).toBe(60);
        expect(target.getStat(DataElapsedTime.type)?.getValue()).toBe(60);
        expect(target.getDistance()?.getValue()).toBe(distance);
      }
      expect(leg.getAllStreams()).toHaveLength(0);
    }
  });

  it.each(['', tcxV1])('keeps a legacy summary with namespace %j', async namespace => {
    const event = await parse(document(activity(summary), namespace));
    const laps = event.getFirstActivity().getLaps();
    expect(laps).toHaveLength(1);
    expect(laps[0].getDuration()?.getValue()).toBe(60);
    expect(laps[0].getDistance()?.getValue()).toBe(125);
  });

  it.each(['before', 'after', 'inside'] as const)('excludes vendor lap fields %s a valid summary', async position => {
    const extension = vendorExtension.replace(
      '<Track>',
      '<Calories>200</Calories><MaximumSpeed>50</MaximumSpeed><Track>'
    );
    const valid = lap(start, 60, 0);
    const source = {
      before: extension + valid,
      after: valid + extension,
      inside: lap(start, 60, 0, extension)
    }[position];
    const doc = document(activity(source));
    const original = doc.toString();
    const event = await parse(doc);
    expect(doc.toString()).toBe(original);
    const control = await parse(document(activity(valid)));
    expect(event.toJSON()).toEqual(control.toJSON());
  });

  it('keeps an activity even when its only lap is omitted during aggregation', async () => {
    const event = await parse(document(activity(lap(start, 0, 0))));
    for (const result of originalAndRestored(event)) {
      expect(result.getActivities()).toHaveLength(1);
      expect(result.startDate).toEqual(new Date(start));
      expect(result.endDate).toEqual(new Date(start));
      expect(result.getFirstActivity().getLaps()).toHaveLength(0);
      expect(result.getFirstActivity().getDuration()?.getValue()).toBe(0);
    }
  });

  it('keeps summary and tracked activities in source order', async () => {
    const event = await parse(document(activity(summary) + activity(tracked)));
    for (const result of originalAndRestored(event)) {
      expect(result.startDate).toEqual(new Date(start));
      expect(result.endDate).toEqual(new Date('2026-01-01T10:01:30Z'));
      const legs = result.getActivities();
      expect(legs.map(leg => leg.getDistance()?.getValue())).toEqual([125, 75]);
      expect(legs.map(leg => leg.getLaps().length)).toEqual([1, 1]);
      expect(legs[0].hasStreamData('Heart Rate')).toBe(false);
      expect(legs[1].getStreamData('Heart Rate').filter(Number.isFinite)).toEqual([120]);
    }
  });
});


it('dispatches concurrent TCX lap decisions through each public importer receiver after the asynchronous boundary', async () => {
  const activeCalls: string[] = [], inactiveCalls: string[] = [];
  const failure = new Error('Synthetic lap decision failure');

  class ActiveImporter extends EventImporterTCX {
    static override isActiveLap(element: HTMLElement): boolean {
      expect(this).toBe(ActiveImporter);
      activeCalls.push(element.getAttribute('StartTime') ?? '');

      return true;
    }
  }

  class InactiveImporter extends EventImporterTCX {
    static override isActiveLap(element: HTMLElement): boolean {
      expect(this).toBe(InactiveImporter);
      inactiveCalls.push(element.getAttribute('StartTime') ?? '');

      return false;
    }
  }

  class ThrowingImporter extends EventImporterTCX {
    static override isActiveLap(): boolean {
      expect(this).toBe(ThrowingImporter);
      throw failure;
    }
  }

  const active = ActiveImporter.getFromXML(document(activity(summary)));
  const inactive = InactiveImporter.getFromXML(document(activity(tracked)), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const rejected = expect(ThrowingImporter.getFromXML(document(activity(summary)))).rejects.toBe(failure);
  expect(activeCalls).toEqual([]);
  expect(inactiveCalls).toEqual([]);
  const [yes, no] = await Promise.all([active, inactive, rejected]);
  expect(activeCalls).toEqual([start]);
  expect(inactiveCalls).toEqual([next]);
  expect(yes.getFirstActivity().getLaps()[0].getStat(DataActiveLap.type)?.getValue()).toBe(true);
  expect(no.getFirstActivity().getLaps()[0].getStat(DataActiveLap.type)?.getValue()).toBe(false);
  expect(no.getFirstActivity().hasStreamData('Heart Rate')).toBe(true);
  await expect(ThrowingImporter.getFromXML(document(lapless + activity(summary)))).rejects.toBeInstanceOf(ParsingEventLibError);
});
