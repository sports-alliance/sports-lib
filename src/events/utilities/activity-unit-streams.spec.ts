import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataGradeAdjustedPace, DataGradeAdjustedPaceMinutesPerMile } from '../../data/data.grade-adjusted-pace';
import { DataGradeAdjustedSpeed, DataGradeAdjustedSpeedKilometersPerHour } from '../../data/data.grade-adjusted-speed';
import { DataPace, DataPaceMinutesPerMile } from '../../data/data.pace';
import { DataSpeed, DataSpeedKilometersPerHour } from '../../data/data.speed';
import { DataSwimPace, DataSwimPaceMinutesPer100Yard } from '../../data/data.swim-pace';
import { DataVerticalSpeed, DataVerticalSpeedMetersPerMinute } from '../../data/data.vertical-speed';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { createActivityUnitStreams, replayUnitFromParent } from './activity-unit-streams';

const families = [
  [ActivityTypes.Running, DataSpeed.type, DataPace.type, DataSpeedKilometersPerHour.type, DataPaceMinutesPerMile.type, 1000, 1.60934],
  [ActivityTypes.Swimming, DataSpeed.type, DataSwimPace.type, DataSpeedKilometersPerHour.type, DataSwimPaceMinutesPer100Yard.type, 100, 0.9144],
  [ActivityTypes.TrailRunning, DataGradeAdjustedSpeed.type, DataGradeAdjustedPace.type, DataGradeAdjustedSpeedKilometersPerHour.type, DataGradeAdjustedPaceMinutesPerMile.type, 1000, 1.60934]
] as const;

it.each(families)('preserves invalid original %s rates while regenerating pace and both unit paths', (sport, rate, pace, speedUnit, paceUnit, scale, multiplier) => {
  const options = new ActivityParsingOptions({ generateUnitStreams: true });
  const activity = new Activity(new Date(0), new Date(4000), sport, new Creator('Synthetic'), options);
  activity.addStream(new Stream(rate, [0, -1, 4, Infinity]));
  activity.recalculate();
  expect(activity.getStream(rate).getData()).toEqual([0, -1, 4, Infinity]);
  expect(activity.getStream(pace).getData()).toEqual([Infinity, null, scale / 4, null]);
  expect(activity.getStream(speedUnit).getData()).toEqual([0, null, 14.4, null]);
  expect(activity.getStream(paceUnit).getData()).toEqual([Infinity, null, scale / 4 * multiplier, null]);
  activity.replaceStreamData(rate, [0, -2, 2, Infinity]);
  activity.recalculate();
  const expected = [Infinity, null, scale / 2 * multiplier, null];
  const full = EventImporterJSON.getActivityFromJSON(activity.toJSON());
  const partial = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [paceUnit] } }));

  expect(full.getStream(rate).getData()).toEqual([0, -2, 2, Infinity]);
  expect(full.getStream(paceUnit).getData()).toEqual(expected);
  expect(partial.getStream(paceUnit).getData()).toEqual(expected);
  expect(EventImporterJSON.getActivityFromJSON(partial.toJSON()).getStream(paceUnit).getData()).toEqual(expected);
  const received = new Activity(new Date(0), new Date(4000), sport, new Creator('Synthetic'), options);

  received.transferStreamsFrom(activity, { alignment: 'relative' });
  expect(received.getStream(rate).getData()).toEqual([0, -2, 2, Infinity]);
  expect(received.getStream(paceUnit).getData()).toEqual(expected);
});

it.each(families)('applies the same %s eligibility to closing display points and second-hop replay', (sport, rate, pace, speedUnit, paceUnit, scale, multiplier) => {
  const original = Stream.fromImportedSamples(rate, [{ time: 0, value: 4, origin: 'calculated' }], {}, 5);
  const points = [{ time: 1000.125, value: -1 }, { time: 2000, value: 0 }, { time: 3000, value: 2 }, { time: 4000, value: Infinity }];
  original.setClosingDisplayPoints(points);
  const converted = createActivityUnitStreams([original], sport, [pace, speedUnit, paceUnit]);
  const base = converted.find(stream => stream.type === pace);
  const unit = converted.find(stream => stream.type === paceUnit);

  expect(original.getClosingDisplayPoints()).toEqual(points);
  expect(base?.getData()).toEqual([scale / 4, null, Infinity, scale / 2, null]);
  expect(unit?.getData()).toEqual([scale / 4 * multiplier, null, Infinity, scale / 2 * multiplier, null]);
  expect(replayUnitFromParent([original], paceUnit, rate)?.getData()).toEqual(unit?.getData());
  expect(base && replayUnitFromParent([base], paceUnit, pace)?.getData()).toEqual(unit?.getData());
  const independent = new Stream(pace, [100, -1, Infinity]);
  const replay = replayUnitFromParent([independent], paceUnit, pace);

  expect(independent.getData()).toEqual([100, -1, Infinity]);
  expect(replay?.getData()).toEqual([100 * multiplier, null, Infinity]);
});


it('keeps independently supplied units and signed vertical rates unchanged', () => {
  const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Running, new Creator('Synthetic'));
  const supplied = new Stream(DataSpeedKilometersPerHour.type, [3, -1, 4]);
  activity.addStreams([new Stream(DataSpeed.type, [2, -1, 4]), supplied, new Stream(DataVerticalSpeed.type, [-2, 0, 3])]);
  activity.recalculate();
  expect(activity.getStream(supplied.type)).toBe(supplied);
  expect(supplied.getData()).toEqual([3, -1, 4]);
  const units = createActivityUnitStreams([activity.getStream(DataVerticalSpeed.type)], ActivityTypes.Running, [DataVerticalSpeedMetersPerMinute.type]);

  expect(units[0].getData()).toEqual([-120, 0, 180]);
});
