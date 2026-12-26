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

it.each(families)('restores earlier owned %s unit grids when their matching original is established', (sport, rate, pace, speedUnit, paceUnit, scale, multiplier) => {
  for (const competing of [false, true]) {
    const activity = new Activity(new Date(0), new Date(5000), sport, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
    const source = [0, -1, 4, Infinity, -Infinity];
    const oldPace = [Infinity, -scale, scale / 4, 0, -0];
    const independent = [200, 300, 400, 500, 600];
    const expectedUnit = competing ? oldPace.map(value => value === 0 ? 0 : value * multiplier) : [Infinity, null, scale / 4 * multiplier, null, null];

    activity.addStreams([
      new Stream(rate, source), new Stream(pace, competing ? independent : oldPace),
      new Stream(speedUnit, [0, -3.6, 14.4, Infinity, -Infinity]), new Stream(paceUnit, oldPace.map(value => value * multiplier))
    ]);
    activity.recalculate();
    const json = activity.toJSON();
    const state = json.recording!.calculationState!;

    // Earlier writers retained these exact generated grids instead of rebuilding them.
    state.generatedStreams.push(speedUnit, paceUnit, ...competing ? [] : [pace]);

    if (!competing) {
      const all = JSON.parse(JSON.stringify(json));
      all.recording.options.streams.includeTypes = activity.getAllStreams().map(stream => stream.type);
      const complete = EventImporterJSON.getActivityFromJSON(all);

      expect(complete.getStream(paceUnit).getData()).toEqual(expectedUnit);
    }

    for (const select of [undefined, [paceUnit], [speedUnit]]) {
      const options = select && new ActivityParsingOptions({ streams: { includeTypes: select } });
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(json)), options);
      const reopened = EventImporterJSON.getActivityFromJSON(restored.toJSON());

      if (select?.includes(paceUnit)) expect(restored.toJSON().recording?.unitConversionParents).toBeUndefined();

      for (const result of [restored, reopened]) {
        if (!select) {
          expect(result.getStream(rate).getData()).toEqual(source);
          expect(result.getStream(pace).getData()).toEqual(competing ? independent : [Infinity, null, scale / 4, null, null]);
        }

        if (!select || select.includes(speedUnit)) expect(result.getStream(speedUnit).getData()).toEqual([0, null, 14.4, null, null]);

        if (!select || select.includes(paceUnit)) expect(result.getStream(paceUnit).getData()).toEqual(expectedUnit);
      }
    }
  }
});

it('preserves independent, detached and unproven historical unit recordings', () => {
  const type = DataSpeedKilometersPerHour.type;

  for (const kind of ['independent', 'detached', 'unproven', 'pending']) {
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
    const expected = [10.8, -3.6, kind === 'unproven' ? 100 : 14.4];

    if (kind !== 'detached') activity.addStream(new Stream(DataSpeed.type, [3, -1, 4]));
    activity.addStream(new Stream(type, expected));
    activity.recalculate();
    const json = activity.toJSON();
    const state = json.recording!.calculationState!;

    if (kind !== 'independent') state.generatedStreams.push(type);

    if (kind === 'pending') {
      state.stale = true;
      state.changed.push(DataSpeed.type);
    }

    const restored = EventImporterJSON.getActivityFromJSON(json);

    expect(restored.getStream(type).getData()).toEqual(expected);
  }
});

it('cannot infer an earlier unit parent from coincident competing projections', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const pace = [250, 0, Infinity, 500];
  const unit = pace.map(value => value * 1.60934);
  activity.addStreams([new Stream(DataSpeed.type, [4, Infinity, 0, 2]), new Stream(DataPace.type, pace), new Stream(DataPaceMinutesPerMile.type, unit)]);
  activity.recalculate();
  const json = activity.toJSON();
  json.recording!.calculationState!.generatedStreams.push(DataPaceMinutesPerMile.type);

  const restored = EventImporterJSON.getActivityFromJSON(json);

  expect(restored.getStream(DataPaceMinutesPerMile.type).getData()).toEqual(unit);

  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, DataPaceMinutesPerMile.type] } });
  const selected = EventImporterJSON.getActivityFromJSON(json, options);
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON(), options);
  const empty = EventImporterJSON.getActivityFromJSON(reopened.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [] } }));
  const broadened = EventImporterJSON.getActivityFromJSON(empty.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, DataPace.type, DataPaceMinutesPerMile.type] } }));

  expect(selected.getStream(DataPaceMinutesPerMile.type).getData()).toEqual(unit);
  expect(reopened.getStream(DataPaceMinutesPerMile.type).getData()).toEqual(unit);
  expect(reopened.toJSON().recording?.unitConversionParents).toBeUndefined();
  expect(EventImporterJSON.getActivityFromJSON(broadened.toJSON()).getStream(DataPaceMinutesPerMile.type).getData()).toEqual(unit);
  expect(broadened.toJSON().recording?.options.streams?.includeTypes).toEqual([DataSpeed.type, DataPaceMinutesPerMile.type]);
});

it.each([false, true])('preserves a formerly filtered pace conversion through a possible sport change (%s)', changedSport => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const pace = new Stream(DataPace.type, [250, 600, Infinity, 500]);
  pace.useFilter({ filterData: values => values.map(value => value === 600 ? 0 : value) });
  activity.addStreams([new Stream(DataSpeed.type, [4, Infinity, 0, 2]), pace]);
  activity.recalculate();
  const type = DataPaceMinutesPerMile.type;
  const expected = [250 * 1.60934, 0, Infinity, 500 * 1.60934];
  expect(activity.getStream(type).getData()).toEqual(expected);

  if (changedSport) {
    activity.type = ActivityTypes.Running;
    activity.recalculate();
  }

  const json = JSON.parse(JSON.stringify(activity.toJSON()));
  const restored = EventImporterJSON.getActivityFromJSON(json);
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, type] } });
  const selected = EventImporterJSON.getActivityFromJSON(json, options);
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON(), options);

  expect(restored.getStream(DataPace.type).getData()).toEqual([250, 600, Infinity, 500]);
  expect(restored.getStream(type).getData()).toEqual(expected);
  expect(reopened.getStream(type).getData()).toEqual(expected);
});

it.each([{ includeTypes: undefined }, { includeTypes: [] }, { includeTypes: [DataSpeed.type, DataPace.type, DataPaceMinutesPerMile.type] }])('keeps ordinary unit generation consistent after changing sports with saved selection $includeTypes', ({ includeTypes }) => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  activity.addStream(new Stream(DataSpeed.type, [3, 2, 0, 4]));
  activity.recalculate();
  const options = includeTypes ? new ActivityParsingOptions({ streams: { includeTypes } }) : undefined;
  const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON(), options);
  const results = [activity, activity.clone(), reopened, EventImporterJSON.getActivityFromJSON(reopened.toJSON(), options)];
  const type = DataPaceMinutesPerMile.type;

  for (const result of results) {
    if (!(result instanceof Activity)) throw new Error('Expected native activity');
    expect(result.toJSON().recording?.unitConversionParents).toBeUndefined();
    result.type = ActivityTypes.Cycling;
    result.recalculate();
    result.editAndRecalculate(() => result.replaceStreamData(DataPace.type, [201, 212, 223, 234]));
    expect(result.toJSON().recording?.unitConversionParents).toContainEqual({ type, parent: DataPace.type });
    expect(result.getStream(type).getData()).toEqual(activity.getStream(type).getData());
  }
});

it.each(['relative', { offsetMs: 1000 }] as const)('transfers the original narrowed unit scope (%s)', alignment => {
  const donor = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const pace = new Stream(DataPace.type, [250, 600, Infinity, 500]);
  pace.useFilter({ filterData: values => values.map(value => value === 600 ? 0 : value) });
  donor.addStreams([new Stream(DataSpeed.type, [4, Infinity, 0, 2]), pace]);
  donor.recalculate();
  const type = DataPaceMinutesPerMile.type;
  const selected = EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type, type] } }));
  const receiverOptions = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: [DataPace.type] } });
  const receiver = new Activity(new Date(30000), new Date(alignment === 'relative' ? 34000 : 36000), ActivityTypes.Cycling, new Creator('Synthetic'), receiverOptions);
  receiver.transferStreamsFrom(selected, { alignment });
  const before = receiver.getStream(type).getData().slice();
  const restored = EventImporterJSON.getActivityFromJSON(receiver.toJSON());

  expect(receiverOptions.streams.includeTypes).toEqual([DataPace.type]);
  expect(receiver.parseOptions.streams.includeTypes).toEqual([DataSpeed.type, type]);
  expect(receiver.parseOptions.generateUnitStreams).toBe(false);
  expect(restored.toJSON().recording?.unitConversionParents).toBeUndefined();
  expect(restored.getStream(type).getData()).toEqual(before);
  expect(EventImporterJSON.getActivityFromJSON(restored.toJSON()).getStream(type).getData()).toEqual(before);
});

it('does not acquire an alternative parent by resaving a coincident filtered conversion', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const pace = new Stream(DataPace.type, [250, 600, Infinity, 500]);
  pace.useFilter({ filterData: values => values.map(value => value === 600 ? 500 : value) });
  activity.addStreams([new Stream(DataSpeed.type, [4, 2, 0, 2]), pace]);
  activity.recalculate();
  const type = DataPaceMinutesPerMile.type;
  const first = EventImporterJSON.getActivityFromJSON(activity.toJSON());
  const second = EventImporterJSON.getActivityFromJSON(first.toJSON());

  expect(first.toJSON().recording?.unitConversionParents).toBeUndefined();
  expect(first.toJSON().recording?.rebuildStreams?.some(unit => unit.type === type) ?? false).toBe(false);

  const receiver = new Activity(new Date(10000), new Date(14000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  receiver.transferStreamsFrom(first, { alignment: 'relative' });
  expect(receiver.getStream(type).getData()).toEqual(first.getStream(type).getData());
  expect(receiver.toJSON().recording?.unitConversionParents).toBeUndefined();

  const shifted = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  shifted.transferStreamsFrom(first, { alignment: { offsetMs: 1000.125 } });
  expect(shifted.toJSON().recording?.unitConversionParents).toBeUndefined();
  expect(EventImporterJSON.getActivityFromJSON(shifted.toJSON()).getStream(type).getData()).toEqual(shifted.getStream(type).getData());

  for (const result of [first, second]) result.editAndRecalculate?.(() => result.replaceStreamData?.(DataSpeed.type, [4, 3, 0, 2]));

  expect(first.getStream(type).getData()).toEqual(second.getStream(type).getData());
});

it('retains a proven grade-adjusted conversion parent before selecting away its source', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.TrailRunning, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const speed = Stream.fromSamples(DataSpeed.type, [3, 4, 5, 6, 7].map((value, index) => ({ time: index * 1000, value })));
  const grade = Stream.fromSamples('Grade Smooth', [{ time: 0, value: 0, evidence: { interval: { direction: 'starting', durationMs: 4000 } } }]);
  const pace = new Stream(DataGradeAdjustedPace.type, [201, 202, 203, 204, 205]);
  pace.useFilter({ filterData: values => values.slice() });
  activity.addStreams([speed, grade, pace]);
  activity.recalculate();
  const type = DataGradeAdjustedPaceMinutesPerMile.type;
  const wire = JSON.parse(JSON.stringify(activity.toJSON()));
  const options = new ActivityParsingOptions({ streams: { includeTypes: [DataGradeAdjustedPace.type, type] } });
  const full = EventImporterJSON.getActivityFromJSON(wire);
  const selected = EventImporterJSON.getActivityFromJSON(wire, options);
  const twice = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  expect(selected.toJSON().recording?.unitConversionParents).toContainEqual({ type, parent: DataGradeAdjustedSpeed.type });

  for (const result of [full, selected, twice]) {
    result.editAndRecalculate?.(() => result.replaceStreamData?.(DataGradeAdjustedPace.type, [201, 212, 223, 234, 245]));
    expect(result.getStream(type).getData()).toEqual(full.getStream(type).getData());
  }
});

it('replays earlier generated closing points only from the actual original display support', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const source = Stream.fromImportedSamples(DataSpeed.type, [{ time: 0, value: 4, origin: 'calculated' }], {}, 5);
  const points = [{ time: 1000.125, value: -1 }, { time: 2000, value: 0 }, { time: 3000, value: 2 }];
  source.setClosingDisplayPoints(points);
  const previous = new Stream(DataPace.type, [250, null, null, null, null]);
  previous.setClosingDisplayPoints(points.map(({ time, value }) => ({ time, value: 1000 / value })));
  activity.addStreams([source, previous]);
  activity.recalculate();
  const json = activity.toJSON();
  json.recording!.calculationState!.generatedStreams.push(DataPace.type);

  const restored = EventImporterJSON.getActivityFromJSON(json);
  const rate = restored.getStream(DataSpeed.type), pace = restored.getStream(DataPace.type);

  if (!(rate instanceof Stream) || !(pace instanceof Stream)) throw new Error('Expected native stream recordings');

  expect(rate.getClosingDisplayPoints()).toEqual(points);
  expect(pace.getData()).toEqual([250, null, Infinity, 500, null]);
  expect(pace.getClosingDisplayPoints()).toEqual([
    { time: 2000, value: Infinity }, { time: 3000, value: 500 }
  ]);
});

it('can distinguish competing originals by retained closing support independent of their filtered grids', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const source = Stream.fromImportedSamples(DataSpeed.type, [{ time: 0, value: 4, origin: 'calculated' }], {}, 5);
  const points = [{ time: 1000.125, value: -1 }, { time: 2000, value: 0 }, { time: 3000, value: 2 }];
  source.setClosingDisplayPoints(points);
  const unit = new Stream(DataPaceMinutesPerMile.type, [250 * 1.60934, null, null, null, null]);
  unit.setClosingDisplayPoints(points.map(({ time, value }) => ({ time, value: 1000 / value * 1.60934 })));
  activity.addStreams([source, new Stream(DataPace.type, [250, -1000, Infinity, 500, null]), unit]);
  activity.recalculate();
  const json = activity.toJSON();
  json.recording!.calculationState!.generatedStreams.push(unit.type);

  const restored = EventImporterJSON.getActivityFromJSON(json);
  const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: [unit.type] } }));

  for (const result of [restored, selected, EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    expect(result.getStream(unit.type).getData()).toEqual([250 * 1.60934, null, Infinity, 500 * 1.60934, null]);
    expect(result.toJSON().recording?.unitConversionParents).toContainEqual({ type: unit.type, parent: DataSpeed.type });
  }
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
