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

const event = (activity: Activity) => {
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
  expect(crop.getCalculationEvidence!()).toBeUndefined();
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
});
