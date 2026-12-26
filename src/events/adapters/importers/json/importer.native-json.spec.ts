import { SwimLength } from '../../../../swim-lengths/swim-length';
import { DataPaceMax } from '../../../../data/data.pace-max';
import { DataPowerCurve } from '../../../../data/data.power-curve';
import { DataPower } from '../../../../data/data.power';
import { DataDuration } from '../../../../data/data.duration';
import type { ActivityCalculationEvidence } from '../../../../activities/activity-calculation-evidence';
import type { StreamJSONInterface } from '../../../../streams/stream';
import { Activity } from '../../../../activities/activity';
import { ActivityTypes } from '../../../../activities/activity.types';
import { ActivityParsingOptions } from '../../../../activities/activity-parsing-options';
import { setRecordingTimeline, setRowRecordingBounds, recordingRowBounds } from '../../../../activities/activity-recording-timeline';
import { Creator } from '../../../../creators/creator';
import { DataEnergy } from '../../../../data/data.energy';
import { DataPowerAvg } from '../../../../data/data.power-avg';
import { DataRiderPositionChangeEvent } from '../../../../data/data.rider-position-change-event';
import { RiderPosition } from '../../../../data/data.cycling-position';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { Lap } from '../../../../laps/lap';
import { LapTypes } from '../../../../laps/lap.types';
import { Stream } from '../../../../streams/stream';
import { IBIStream } from '../../../../streams/ibi-stream';
import { isNativeStream } from '../../../../streams/stream-views';
import { Event } from '../../../event';
import { FileType } from '../../file-type.enum';
import { EventExporterJSON } from '../../exporters/exporter.json';
import { SportsLib } from '../../../../sports-lib';
import { ActivityUtilities } from '../../../utilities/activity.utilities';
import { EventUtilities } from '../../../utilities/event.utilities';
import { retainImportedNativeSamples } from '../../../utilities/imported-source-evidence';
import { fileFunctionalThresholdPower, fileHeartRateCalibration } from '../../../utilities/tss/tss-evaluation';
import { EventImporterJSON } from './importer.json';
import type { LegacyJSONWarning } from '../../../event-json-options';
import type { ActivityInterface } from '../../../../activities/activity.interface';

const child = () => new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

const event = (activity: ActivityInterface) => {
  const result = new Event('Synthetic', activity.startDate, activity.endDate, FileType.FIT);
  result.addActivity(activity);

  return result;
};

function native(activity: ActivityInterface, type: string) {
  const stream = activity.getStream(type);

  if (!isNativeStream(stream)) throw new Error('Expected native capability');

  return stream;
}

it('round-trips an event, exact row clocks, edited recording identities and selective detached evidence through JSON text', async () => {
  const activity = child();
  setRecordingTimeline(activity, { originFractionMs: 0.125, start: 0, end: 5000.5 });
  const lap = new Lap(new Date(0), new Date(5000), 3, LapTypes.Manual);
  setRowRecordingBounds(lap, 0.125, 0.625);
  lap.addStat(new DataEnergy(10));
  activity.addLap(lap);

  const power = Stream.fromSamples('Power', [
    { id: 'zero', time: 100.25, value: 0, evidence: { sensorId: 'meter' } },
    { id: 'invalid', time: 100.25, value: 65535, validity: 'invalid' },
    { id: 'last', time: 5000.5, value: 200 }
  ], { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 2 } });

  activity.addStreams([power, new IBIStream([800, 900], [800, 2500])]);
  activity.addEvent(new DataStopEvent(1.000125));
  activity.addEvent(new DataStartEvent(2.000250));
  activity.addEvent(new DataRiderPositionChangeEvent(3.125, RiderPosition.STANDING));
  retainImportedNativeSamples(activity, 'Power', [{ id: 'alternative', time: 100.25, value: null, validity: 'invalid', origin: 'recorded' }], { compressedPowerCounters: [{ time: 250.5, value: 4242 }] });
  power.updateSample('last', 300);
  const retired = power.insertSample({ id: 'edit:0', time: 1000, value: 150 });
  power.removeSample(retired);
  const input = event(activity);
  activity.setID('leg');
  input.setID('event');
  const wire = await EventExporterJSON.getAsString(input);
  expect(JSON.parse(wire)).toEqual(JSON.parse(JSON.stringify(input)));
  expect(JSON.parse(wire).schemaVersion).toBe(1);
  let restored = SportsLib.importFromJSON(JSON.parse(wire));

  for (let i = 0; i < 2; i++) {
    const reopened = restored.getFirstActivity();
    expect(restored.getID()).toBe('event');
    expect(reopened.getID()).toBe('leg');
    expect(reopened.getRecordingTimeline!()).toEqual(activity.getRecordingTimeline());
    expect(recordingRowBounds(reopened, reopened.getLaps()[0])).toEqual(recordingRowBounds(activity, lap));
    expect(native(reopened, 'Power').getSamples()).toEqual(power.getSamples());
    expect(native(reopened, 'Power').getRecordingRevision()).toBe(power.getRecordingRevision());
    expect(native(reopened, 'IBI').getSamples()).toEqual(native(activity, 'IBI').getSamples());
    expect(reopened.getAllEvents().map(value => value.toJSON())).toEqual(activity.getAllEvents().map(value => value.toJSON()));
    expect(reopened.getAllRiderPositionChangeEvents()[0].positionChange).toBe(RiderPosition.STANDING);
    expect(ActivityUtilities.getImportedSourceEvidence(reopened, 'Power')).toEqual(ActivityUtilities.getImportedSourceEvidence(activity, 'Power'));
    expect(() => native(reopened, 'Power').insertSample!({ id: retired, time: 1000, value: 100 })).toThrow();
    restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(restored)));
  }

  const selected = SportsLib.importFromJSON(JSON.parse(wire), new ActivityParsingOptions({ streams: { includeTypes: ['Power'] } })).getFirstActivity();
  expect(selected.getAllStreams().map(stream => stream.type)).toEqual(['Power']);
  expect(native(selected, 'Power').getSamples()).toEqual(power.getSamples());
  expect(ActivityUtilities.getImportedSourceEvidence(selected, 'Power')).toEqual(ActivityUtilities.getImportedSourceEvidence(activity, 'Power'));
});

it('retains existing generated authority but preserves independent zero and omits private calibration', () => {
  const activity = child();
  activity.addStream(new Stream('Power', [200, 200, 200, 200, 200]));
  activity.addStat(new DataEnergy(0));
  const input = event(activity);
  EventUtilities.generateStatsForAll(input);
  fileFunctionalThresholdPower.set(activity, 1234.56789);
  fileHeartRateCalibration.set(activity, { thresholdFallbackHR: 987.654321 });
  const wire = JSON.stringify(input);
  expect(wire).not.toContain('1234.56789');
  expect(wire).not.toContain('987.654321');
  expect(wire).not.toContain('thresholdFallbackHR');
  const restored = SportsLib.importFromJSON(JSON.parse(wire));
  const a = restored.getFirstActivity();
  expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(200);
  expect(a.getStat(DataEnergy.type)?.getValue()).toBe(0);
  a.editAndRecalculate!(() => a.getStream('Power').setData([300, 300, 300, 300, 300]));
  expect(a.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
  expect(restored.getStat(DataPowerAvg.type)?.getValue()).toBe(300);
  expect(a.getStat(DataEnergy.type)?.getValue()).toBe(0);
});

it('retains the public pace fallback switch without exporting parser calibration', () => {
  const activity = child();
  activity.parseOptions = new ActivityParsingOptions({ tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 4.123456 } } });
  activity.addStream(Stream.fromSamples('Speed', [{ time: 0, value: 3 }]));
  const direct = activity.toJSON();
  const wire = JSON.parse(JSON.stringify(direct));

  expect(direct.recording?.options.tss).toEqual({ enableHeuristicFallbacks: false });
  expect(JSON.stringify(wire)).not.toContain('4.123456');

  for (const json of [direct, wire]) {
    const restored = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } }));

    expect(restored.parseOptions.tss?.enableHeuristicFallbacks).toBe(false);
    expect(restored.parseOptions.tss?.overrides.functionalThresholdPace).toBeUndefined();
    expect(restored.toJSON().recording?.options.tss).toEqual({ enableHeuristicFallbacks: false });
  }

  delete wire.recording.options.tss;
  expect(EventImporterJSON.getActivityFromJSON(wire).parseOptions.tss?.enableHeuristicFallbacks).toBe(true);
  expect(child().toJSON().recording?.options.tss).toBeUndefined();

  wire.recording.options.tss = { enableHeuristicFallbacks: 'false' };
  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native JSON option');
});

it('keeps the explicit legacy payload and reports applicable losses without exposing source arrays in summary fields', () => {
  const activity = child();
  activity.addStream(Stream.fromSamples('Power', [{ id: 'a', time: 100.25, value: 200 }, { id: 'b', time: 100.25, value: null, validity: 'invalid' }]));
  retainImportedNativeSamples(activity, 'Heart Rate', [{ id: 'hidden', time: 200.25, value: 121, origin: 'recorded', validity: 'valid' }]);
  const input = event(activity), warnings: LegacyJSONWarning[] = [];
  const legacy = input.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });
  expect(legacy.schemaVersion).toBeUndefined();
  expect(legacy.activities[0].streams).toContainEqual({ type: 'Power', data: [200] });
  expect(warnings).toEqual(expect.arrayContaining([{ loss: 'timing', streamType: 'Power', activityIndex: 0 }, { loss: 'sample-identity', streamType: 'Power', activityIndex: 0 }, { loss: 'invalid-observations', streamType: 'Power', activityIndex: 0 }, { loss: 'source-evidence', activityIndex: 0 }]));
  const serialized = JSON.parse(JSON.stringify(input.toJSON()));
  delete serialized.activities[0].streams;
  expect(JSON.stringify(serialized)).not.toContain('hidden');
  expect(EventImporterJSON.getEventFromJSON(serialized).getFirstActivity().getAllStreams()).toEqual([]);
});


it.each([false, true])('reports inherited timer-stop loss once on aligned power recordings (cropped=%s)', cropped => {
  const length = 30999;
  const legacy: unknown[] = [];

  for (const stopped of [false, true]) {
    const source = new Activity(new Date(0), new Date(length), ActivityTypes.Cycling, new Creator('Synthetic'));

    source.addStream(Stream.fromSamples('Power', Array.from({ length: 31 }, (_, index) => ({ time: index * 1000, value: index ? 100 : 800 }))));

    if (stopped) source.addEvent(new DataStopEvent(length / 1000));

    source.recalculate();
    const receiver = new Activity(new Date(0), new Date(33000), ActivityTypes.Cycling, new Creator('Synthetic'));

    receiver.transferStreamsFrom(source, { alignment: 'relative' });

    if (cropped) receiver.cropPrecise({ start: 0, end: length });

    expect(source.getAllEvents()).toHaveLength(stopped ? 1 : 0);

    for (const activity of [receiver, EventImporterJSON.getActivityFromJSON(receiver.toJSON())]) {
      const input = event(activity), before = input.toJSON(), warnings: LegacyJSONWarning[] = [];
      const output = input.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });
      const timing = native(activity, 'Power').getNativeTimingEvidence();
      const powerWarnings = warnings.filter(warning => warning.loss === 'timing' && warning.streamType === 'Power');

      expect(timing?.inheritedTimerStopsMs).toEqual(stopped ? [length] : undefined);
      expect(activity.getCalculationEvidence?.()?.aggregations?.find(item => item.family === 'Power Normalized')?.denominator).toBe(stopped ? 1 : 2);
      expect(powerWarnings).toHaveLength(stopped || !cropped ? 1 : 0);
      expect(activity.getAllEvents()).toHaveLength(0);
      expect(input.toJSON()).toEqual(before);
      legacy.push(output.activities[0].streams);
    }
  }

  expect(legacy[0]).toEqual(legacy[1]);
  expect(legacy[2]).toEqual(legacy[3]);
  expect(legacy[0]).toEqual(legacy[2]);
});

it('reconstructs exact owned unit conversions in their original positions and preserves selected or manually edited generated data', () => {
  const activity = new Activity(new Date(0), new Date(4000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  activity.addStreams([new Stream('Distance', [0, 3, 6, 9, 12]), new Stream('Speed', [0, 3, null, 3, 3])]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const json = activity.toJSON();
  const speedUnit = 'Speed in kilometers per hour';
  expect(json.recording?.rebuildStreams?.map(value => value.type)).toContain(speedUnit);
  expect(json.recording?.rebuildStreams?.map(value => value.type)).toContain('Pace');
  expect(Array.isArray(json.streams) && json.streams.some(stream => stream.type === speedUnit)).toBe(false);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(json)));
  expect(restored.getAllStreams().map(stream => [stream.type, stream.getData()])).toEqual(activity.getAllStreams().map(stream => [stream.type, stream.getData()]));
  expect(JSON.parse(JSON.stringify(restored.toJSON()))).toEqual(JSON.parse(JSON.stringify(json)));

  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(json)), new ActivityParsingOptions({ streams: { includeTypes: [speedUnit] } }));
  expect(selected.getAllStreams().map(stream => stream.type)).toEqual([speedUnit]);
  const selectedJSON = selected.toJSON();
  expect(selectedJSON.recording?.rebuildStreams).toBeUndefined();
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(selectedJSON))).getStreamData(speedUnit)).toEqual(activity.getStreamData(speedUnit));

  activity.getStream(speedUnit).setData([1, 2, 3]);
  const edited = activity.toJSON();
  expect(edited.recording?.rebuildStreams?.map(value => value.type) ?? []).not.toContain(speedUnit);
  expect(EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(edited))).getStreamData(speedUnit)).toEqual([1, 2, 3]);
});

it('retains explicit exclusions, versioned aggregation and original power evidence without promoting them to observations', () => {
  const activity = child();

  const power = Stream.fromSamples('Power', [
    { id: 'a', time: 0, value: 900, origin: 'recorded', evidence: { interval: { direction: 'starting', durationMs: 800 }, sensorId: 'meter' } },
    { id: 'b', time: 800, value: 900, origin: 'recorded', evidence: { interval: { direction: 'starting', durationMs: 800 }, sensorId: 'meter' } }
  ]);

  activity.addStream(power);
  activity.powerCurve = new DataPowerCurve([1, 2, 3].map((duration, index) => ({ duration: new DataDuration(duration), power: new DataPower([900, 600, 400][index]) })));
  activity.addStat(activity.powerCurve);
  const ranges = [{ start: 100.25, end: 1000.75 }, { start: 2000, end: 3000 }];
  activity.setConfirmedPaceExclusions(ranges);

  const input: ActivityCalculationEvidence = {
    aggregations: [{ evidenceVersion: 1, calculationVersion: 1, family: 'power', provenance: 'calculated', validity: 'valid', weighting: 'measurement-integral', numerator: 1440000, denominator: 1600, recordings: [{ type: 'Power', revision: power.getRecordingRevision() }], support: [{ start: 0, end: 1600 }] }],
    powerCapacityWitness: { evidenceVersion: 1, policyVersion: 1, activityStartDate: 0, timeline: activity.getRecordingTimeline(), recordingRevision: power.getRecordingRevision(), curve: [900, 600, 400], start: 300, durationMs: 1000, contributions: [
      { id: 'a', time: 0, start: 300, end: 800, watts: 900, origin: 'recorded', sensorId: 'meter' },
      { id: 'b', time: 800, start: 800, end: 1300, watts: 900, origin: 'recorded', sensorId: 'meter' }
    ] }
  };

  activity.setCalculationEvidence(input);
  ranges[0].start = 400;
  expect(activity.getConfirmedPaceExclusions()[0].start).toBe(100.25);
  expect(Object.isFrozen(activity.getCalculationEvidence()?.powerCapacityWitness?.contributions[0])).toBe(true);
  const output = JSON.parse(JSON.stringify(event(activity)));
  const reopened = SportsLib.importFromJSON(output).getFirstActivity();
  expect(reopened.getCalculationEvidence!()).toEqual(activity.getCalculationEvidence());
  expect(reopened.getConfirmedPaceExclusions!()).toEqual(activity.getConfirmedPaceExclusions());
  expect(reopened.getAllStreams().map(stream => stream.type)).toEqual(['Power']);
  const clone = reopened.clone!();
  expect(clone.getCalculationEvidence!()).toEqual(reopened.getCalculationEvidence!());
  expect(() => clone.editAndRecalculate!(() => {
    clone.setConfirmedPaceExclusions!([{ start: 1, end: 10 }]);
    clone.setCalculationEvidence!();
    throw new Error('rollback');
  })).toThrow('rollback');
  expect(clone.getCalculationEvidence!()).toEqual(reopened.getCalculationEvidence!());
  expect(clone.getConfirmedPaceExclusions!()).toEqual(reopened.getConfirmedPaceExclusions!());
  native(clone, 'Power').updateSample!('a', 900);
  expect(clone.getCalculationEvidence!()).toBeUndefined();
  expect(reopened.getCalculationEvidence!()).toEqual(activity.getCalculationEvidence());
  const crop = reopened.clone!();
  crop.cropPrecise!({ start: 500.125, end: 2500.125 });
  expect(crop.getConfirmedPaceExclusions!()).toEqual([{ start: 0, end: 500.625 }, { start: 1499.875, end: 2000 }]);
  expect(crop.getCalculationEvidence!()?.powerCapacityWitness).toBeUndefined();
  expect(crop.getCalculationEvidence!()?.aggregations).toEqual([expect.objectContaining({ family: 'Average Power',
    numerator: 900 * (1600 - 500.125), denominator: 1600 - 500.125, support: [{ start: 0, end: 1600 - 500.125 }] })]);
  const stripped = JSON.parse(JSON.stringify(output));
  delete stripped.activities[0].streams;
  expect(SportsLib.importFromJSON(stripped).getFirstActivity().getCalculationEvidence!()).toBeUndefined();
  const warnings: LegacyJSONWarning[] = [];
  event(activity).toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });
  expect(warnings.map(warning => warning.loss)).toEqual(expect.arrayContaining(['confirmed-exclusions', 'calculation-evidence']));
  expect(() => activity.setConfirmedPaceExclusions([{ start: 1000, end: 2000 }, { start: 1500, end: 2500 }])).toThrow('interval');
  expect(activity.getConfirmedPaceExclusions()[0].start).toBe(100.25);
  const corrupted = JSON.parse(JSON.stringify(output));
  const context = corrupted.activities[0].streams.find((stream: StreamJSONInterface) => stream.role === 'source-context');
  context.sourceContext.calculationEvidence.powerCapacityWitness.contributions[0].watts = 800;
  expect(() => SportsLib.importFromJSON(corrupted)).toThrow('original observation');
  context.sourceContext.calculationEvidence.powerCapacityWitness.contributions[0].watts = 900;
  context.sourceContext.calculationEvidence.aggregations[0].recordings[0].revision = 2;
  expect(() => SportsLib.importFromJSON(corrupted)).toThrow('Stale calculation');
  const pause = JSON.parse(JSON.stringify(output));
  pause.activities[0].events = [{ [DataStopEvent.type]: 0.4 }, { [DataStartEvent.type]: 0.9 }];
  expect(() => SportsLib.importFromJSON(pause)).toThrow('timer pause');
  const timed = reopened.clone!();
  timed.addEvent(new DataStopEvent(0.4));
  expect(timed.getCalculationEvidence!()).toBeUndefined();
  expect(timed.hasStaleCalculations!()).toBe(true);
  const retainedEvidence = reopened.clone!();
  const aggregations = retainedEvidence.getCalculationEvidence!()!.aggregations!;
  retainedEvidence.setCalculationEvidence!({ ...retainedEvidence.getCalculationEvidence!(), aggregations: [...aggregations,
    { ...aggregations[0], family: 'pace' }, { ...aggregations[0], family: 'device-distance', provenance: 'device', weighting: 'elapsed-duration-estimate', recordings: [] }] });
  retainedEvidence.setConfirmedPaceExclusions!([{ start: 5, end: 15 }]);
  expect(retainedEvidence.getCalculationEvidence!()?.aggregations?.map(item => item.family)).toEqual(['power', 'device-distance']);
});

it('validates envelopes, exact bounds, reconstruction ownership and canonical stream aliases', () => {
  const activity = child();
  activity.addStreams([new Stream('Power', [200, 200]), new Stream('Left Balance', [48, 49])]);
  const original = JSON.parse(JSON.stringify(event(activity)));
  const reopened = SportsLib.importFromJSON(original).getFirstActivity();
  expect(reopened.getAllStreams().length).toBe(2);
  expect(reopened.getAllStreams()[1].getData()).toEqual([48, 49]);
  const noEventVersion = { ...original, schemaVersion: undefined };
  expect(() => SportsLib.importFromJSON(noEventVersion)).toThrow('Mixed');
  const noChildVersion = { ...original, activities: [{ ...original.activities[0], schemaVersion: undefined }] };
  expect(() => SportsLib.importFromJSON(noChildVersion)).toThrow('Mixed');
  const invalidClock = JSON.parse(JSON.stringify(original));
  invalidClock.activities[0].recording.timeline.end = 10000;
  expect(() => SportsLib.importFromJSON(invalidClock)).toThrow('timeline');
  const running = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'));
  running.addStream(new Stream('Speed', [2, 2, 2, 2]));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(running);
  const conversion = JSON.parse(JSON.stringify(running));
  expect(conversion.recording.rebuildStreams.length).toBeGreaterThan(0);
  const unit = conversion.recording.rebuildStreams[0].type;
  conversion.recording.calculationState.generatedStreams = conversion.recording.calculationState.generatedStreams.filter((type: string) => type !== unit);
  expect(() => EventImporterJSON.getActivityFromJSON(conversion)).toThrow('reconstruction instruction');
  conversion.recording.calculationState.generatedStreams.push(unit);
  conversion.streams.push({ type: 'Time', data: [], role: 'source-context', sourceContext: { calculationEvidence: { aggregations: [{
    family: 'pace', evidenceVersion: 1, calculationVersion: 1, weighting: 'sample-count', numerator: 100, denominator: 2, provenance: 'calculated', validity: 'valid', recordings: [{ type: unit, revision: 99 }]
  }] } } });

  for (const options of [undefined, new ActivityParsingOptions({ streams: { includeTypes: ['Speed'] } })]) {
    expect(() => EventImporterJSON.getActivityFromJSON(conversion, options)).toThrow('Stale calculation');
  }
});

it('preserves generated event pace ownership after reopening and editing a merged zero-speed leg', () => {
  const running = () => new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: true }));
  const first = running(), second = running();
  second.startDate = new Date(6000);
  second.endDate = new Date(11000);
  first.addStream(new Stream('Speed', [0, 0, 0, 0, 0]));
  second.addStream(new Stream('Speed', [2, 2, 2, 2, 2]));
  const left = event(first), right = event(second);
  EventUtilities.generateStatsForAll(left);
  EventUtilities.generateStatsForAll(right);
  const merged = EventUtilities.mergeEvents([left, right]);
  const reopened = SportsLib.importFromJSON(JSON.parse(JSON.stringify(merged)));
  merged.getFirstActivity().editAndRecalculate!(() => merged.getFirstActivity().getStream('Speed').setData([4, 4, 4, 4, 4]));
  reopened.getFirstActivity().editAndRecalculate!(() => reopened.getFirstActivity().getStream('Speed').setData([4, 4, 4, 4, 4]));
  expect(merged.getStat('Average Speed')?.getValue()).toBe(3);
  expect(reopened.getStat('Average Speed')?.getValue()).toBe(3);
  expect(merged.getStat('Average Pace')?.getValue()).toBe(1000 / 3);
  expect(reopened.getStat('Average Pace')?.getValue()).toBe(1000 / 3);
});

it('reports rider-position loss even when no stream measurements exist', () => {
  const activity = child(), warnings: LegacyJSONWarning[] = [];
  activity.addEvent(new DataRiderPositionChangeEvent(1, RiderPosition.STANDING));
  activity.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });
  expect(warnings).toContainEqual({ loss: 'source-evidence' });
});

it('reconstructs shared display occupancy without hydrating unrelated primary streams', () => {
  const activity = child();
  activity.addStreams([new Stream('Heart Rate', [120, null, null, null, 130]), new Stream('Power', [null, 100, null, 100, null])]);
  ActivityUtilities.addMissingDataToStreams(activity);
  const json = JSON.parse(JSON.stringify(activity));
  const selected = EventImporterJSON.getActivityFromJSON(json, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  expect(selected.getAllStreams().map(stream => stream.type)).toEqual(['Heart Rate']);
  expect(selected.getStreamData('Heart Rate')).toEqual(activity.getStreamData('Heart Rate'));
});

it.each([
  [5000, 1250.1], [5000, 4000.1], [5000, 4000.2], [5000, 4000.3], [12000000, 11999000.1], [12000000, 11999500.1]
])('retains the precise terminal clock through repeated fractional crops and JSON reopening (%s, %s)', (duration, nextStart) => {
  const activity = new Activity(new Date(0), new Date(duration), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  activity.addStream(Stream.fromSamples('Power', [{ id: 'terminal', time: duration, value: 120 }]));
  activity.addLap(new Lap(new Date(0), new Date(duration), 1, LapTypes.Manual));
  activity.cropPrecise({ start: 0.1, end: duration });
  let reopened = SportsLib.importFromJSON(JSON.parse(JSON.stringify(event(activity)))).getFirstActivity();
  reopened.cropPrecise!({ start: nextStart, end: duration - 0.1 });
  const clock = reopened.getRecordingTimeline!();
  expect(clock.end).toBeCloseTo(duration - 0.1 - nextStart, 7);
  expect(+reopened.endDate).toBe(duration);
  expect(+reopened.getLaps()[0].endDate).toBe(duration);
  expect(native(reopened, 'Power').getSamples()).toEqual([expect.objectContaining({ id: 'terminal', time: clock.end, value: 120 })]);

  for (let i = 0; i < 2; i++) {
    reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(reopened)));
    expect(reopened.getRecordingTimeline!()).toEqual(clock);
    reopened.cropPrecise!({ start: 0, end: clock.end });
    expect(+reopened.endDate).toBe(duration);
    expect(+reopened.getLaps()[0].endDate).toBe(duration);
    expect(native(reopened, 'Power').getSamples()).toEqual([expect.objectContaining({ id: 'terminal', time: clock.end, value: 120 })]);
  }

  const malformed = JSON.parse(JSON.stringify(reopened));
  malformed.recording.timeline.end -= 0.01;
  expect(() => EventImporterJSON.getActivityFromJSON(malformed)).toThrow('Invalid recording timeline');
});

it('retains original whole-lap generated and explicit nonfinite summaries separately from a cropped lap', () => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const lap = new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual);
  lap.addStat(new DataPaceMax(Infinity));
  activity.addLap(lap);
  activity.addStream(new Stream('Speed', [0, 1, 1, 1, 1, 1]));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  const original = activity.toJSON().laps[0];
  expect(original.generatedStatTypes?.length).toBeGreaterThan(0);
  expect(original.generatedStatTypes).not.toContain(DataPaceMax.type);
  expect(original.nonFiniteStats).toContainEqual({ type: DataPaceMax.type, value: 'Infinity' });
  activity.cropPrecise({ start: 1000, end: 5000 });
  const cropped = activity.getLaps()[0];
  expect(cropped.sourceLap?.stats).toEqual(original.stats);
  expect(cropped.sourceLap?.generatedStatTypes).toEqual(original.generatedStatTypes);
  expect(cropped.sourceLap?.nonFiniteStats).toEqual(original.nonFiniteStats);
  expect(cropped.getStat(DataPaceMax.type)?.getValue()).toBe(1000);
  const opened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity)));
  expect(opened.getLaps()[0].sourceLap).toEqual(cropped.sourceLap);
  expect(opened.getLaps()[0].getStat(DataPaceMax.type)?.getValue()).toBe(1000);
  const bad = JSON.parse(JSON.stringify(activity));
  bad.laps[0].sourceLap.nonFiniteStats[0].value = 'invalid';
  expect(() => EventImporterJSON.getActivityFromJSON(bad)).toThrow('nonfinite summary');
});

it('binds native aggregation evidence to the canonical recording even when its attached source used an alias', () => {
  const activity = child();
  const alias = Stream.fromSamples('Left Balance', [{ time: 0, value: 48 }, { time: 1000, value: 50 }]);
  activity.addStream(alias);
  activity.setCalculationEvidence({ aggregations: [{ family: 'balance', evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid', weighting: 'sample-count', numerator: 98, denominator: 2, recordings: [{ type: alias.type, revision: 0 }] }] });
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity)));
  const type = reopened.getAllStreams()[0].type;
  expect(type).toBe('Power Balance Left');
  expect(reopened.getCalculationEvidence!()?.aggregations?.[0].recordings).toEqual([{ type, revision: 0 }]);
  native(reopened, type).updateSample!(0, 49);
  expect(reopened.getCalculationEvidence!()).toBeUndefined();
  expect(reopened.hasStaleCalculations!()).toBe(true);
  alias.updateSample(0, 49);
  expect(activity.getCalculationEvidence()).toBeUndefined();
});

it('uses the same six-position compatibility clock when writing and reading a fractional legacy duration', () => {
  const activity = new Activity(new Date(0), new Date(4100), ActivityTypes.Cycling, new Creator('Synthetic'));
  activity.addStreams([new Stream('Heart Rate', [120, null, null, 130, null, null]), new Stream('Power', [200, null, 200, null, null, 200])]);
  ActivityUtilities.addMissingDataToStreams(activity);
  const reopened = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity)));
  expect(reopened.getStreamData('Heart Rate')).toEqual(activity.getStreamData('Heart Rate'));
  expect(reopened.getStreamData('Heart Rate')).toHaveLength(6);
});

it('rejects timer event writes to a different owner before a failed coordinated edit', () => {
  const activity = child(), other = child();
  other.setCalculationEvidence({ aggregations: [{ family: 'hr', evidenceVersion: 1, calculationVersion: 1, provenance: 'calculated', validity: 'valid', weighting: 'measurement-integral', numerator: 100, denominator: 1, recordings: [] }] });
  const evidence = other.getCalculationEvidence();

  for (const edit of [() => other.addEvent(new DataStopEvent(1)), () => other.setAllEvents([new DataStopEvent(1)])]) {
    expect(() => activity.editAndRecalculate(edit)).toThrow('another activity');
    expect(other.getAllEvents()).toEqual([]);
    expect(other.getCalculationEvidence()).toBe(evidence);
    expect(other.hasStaleCalculations()).toBe(false);
  }
});


it('retains independently attached canonical and alias recordings instead of dropping one', () => {
  const activity = child();
  activity.addStreams([new Stream('Left Balance', [48, 49]), new Stream('Power Balance Left', [53, 54])]);
  const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity)));
  expect(restored.getAllStreams().map(stream => [stream.type, stream.getData()])).toEqual(activity.getAllStreams().map(stream => [stream.type, stream.getData()]));
  const selected = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity)), new ActivityParsingOptions({ streams: { includeTypes: ['Left Balance'] } }));
  expect(selected.getAllStreams().map(stream => [stream.type, stream.getData()])).toEqual([['Power Balance Left', [53, 54]]]);
});


it.each([false, true])('preserves wholly retained terminal lap and length ownership after fractional reopening (%s)', partial => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Swimming, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const lap = new Lap(new Date(4250), new Date(5000), 1, LapTypes.Manual);
  lap.addStat(new DataEnergy(35));
  activity.addLap(lap);
  activity.addSwimLength(SwimLength.fromJSON({ index: 0, lapIndex: 1, startDate: 4250, endDate: 5000, type: 'active', stroke: 'freestyle', strokes: 10,
    elapsedTime: 0.75, timerTime: 0.75, distance: 25, poolLength: 25, avgSpeed: 33.333, avgCadence: 30, avgHeartRate: 120, maxHeartRate: 125, swolf: 12, calories: 2 }));
  activity.addStream(Stream.fromSamples('Heart Rate', [{ id: 'terminal', time: 5000, value: 120 }]));
  const reopen = (value: ActivityInterface) => EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(value)));
  activity.cropPrecise({ start: 0.1, end: 5000 });
  let restored = reopen(activity);
  restored.cropPrecise!({ start: 4000.1, end: 4999.9 });
  restored = reopen(restored);
  const end = restored.getRecordingTimeline!().end;
  restored.cropPrecise!({ start: 1, end: partial ? end - 0.01 : end });
  restored = reopen(restored);
  const retainedLap = restored.getLaps()[0], retainedLength = restored.getSwimLengths()[0];
  expect(+retainedLap.endDate).toBe(partial ? 4999 : 5000);
  expect(+retainedLength.endDate).toBe(partial ? 4999 : 5000);
  expect(recordingRowBounds(restored, retainedLap).end).toBe(restored.getRecordingTimeline!().end);
  expect(recordingRowBounds(restored, retainedLength).end).toBe(restored.getRecordingTimeline!().end);
  expect(retainedLap.getStat(DataEnergy.type)?.getValue()).toBe(partial ? undefined : 35);
  expect(retainedLength.distance?.getValue()).toBe(partial ? undefined : 25);
  expect(retainedLength.lapIndex).toBe(1);
  expect(retainedLap.sourceLap?.stats[DataEnergy.type]).toBe(partial ? 35 : undefined);
  expect(retainedLength.sourceLength?.distance).toBe(partial ? 25 : undefined);
  expect(native(restored, 'Heart Rate').getSamples().map(sample => sample.id)).toEqual(partial ? [] : ['terminal']);
});

it.each([undefined, 0, 1234000])('preserves an undated historical summary across repeated native and legacy wire reopening (start=%s)', startDate => {
  const historical = event(child()).toJSON({ format: 'legacy' });
  // Historical analytics and summary exports may omit both dates or only endDate.
  const summary = { ...historical, startDate, endDate: undefined, activities: [], stats: { 'Average Power': 123 } };
  let restored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(summary)));
  expect(restored.getActivities()).toHaveLength(0);
  expect(restored.getStat(DataPowerAvg.type)?.getValue()).toBe(123);

  for (const format of ['native', 'legacy', 'native'] as const) {
    const wire = JSON.parse(JSON.stringify(restored.toJSON({ format })));
    expect(wire.startDate).toBe(startDate ?? null);
    expect(wire.endDate).toBeNull();
    restored = SportsLib.importFromJSON(wire);
    expect(+restored.startDate).toBe(startDate ?? NaN);
    expect(+restored.endDate).toBeNaN();
    expect(restored.getStat(DataPowerAvg.type)?.getValue()).toBe(123);
  }

  const valid = restored.toJSON();
  expect(() => EventImporterJSON.getEventFromJSON({ ...valid, startDate: Infinity })).toThrow('Invalid native JSON dates');
  expect(() => EventImporterJSON.getEventFromJSON({ ...valid, startDate: 1000, endDate: 0 })).toThrow('Invalid native JSON dates');
  const recording = event(child()).toJSON();
  const malformed = JSON.parse(JSON.stringify({ ...recording, endDate: NaN }));
  expect(() => EventImporterJSON.getEventFromJSON(malformed)).toThrow('Invalid native JSON dates');
});


it.each([{ index: 0, recordingTimeMs: 0 }, { index: 7, recordingTimeMs: 7000 }])('validates even redundant supplied native timer offsets on a fractional leg (%j)', offset => {
  const activity = child();
  setRecordingTimeline(activity, { originFractionMs: 0, start: 0.125, end: 5000.125 });
  const json = activity.toJSON();
  json.events = [{ [DataStopEvent.type]: offset }];

  expect(() => EventImporterJSON.getActivityFromJSON(json)).toThrow('Invalid native timer offset');
});
