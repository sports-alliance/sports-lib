import { Activity } from '../../activities/activity';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataDistance } from '../../data/data.distance';
import { DataDuration } from '../../data/data.duration';
import { DataPowerAvg } from '../../data/data.power-avg';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DynamicDataLoader } from '../../data/data.store';
import { DataTimerTime } from '../../data/data.timer-time';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Stream } from '../../streams/stream';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { ActivityUtilities } from './activity.utilities';

const selected = new ActivityParsingOptions({ streams: { includeTypes: ['EVPE'] } });

function recording(offset: number, type: string, value: number, count: number) {
  const activity = new Activity(new Date(offset), new Date(offset + 10000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  activity.addStat(new DataTimerTime(10));
  activity.addStat(new DataDuration(10));
  activity.addStat(new DataDistance(0));
  activity.addStream(Stream.fromSamples(type, Array.from({ length: count }, (_, index) => ({
    time: index * 1000 + 100.125, value, evidence: { interval: { direction: 'starting', durationMs: 1000 } }
  }))));
  activity.addStream(Stream.fromSamples('EVPE', [{ time: 100.125, value: 7 }]));
  activity.recalculate();

  return activity;
}

function open(activity: Activity, selection?: ActivityParsingOptions) {
  const restored = EventImporterJSON.getActivityFromJSON(activity.toJSON(), selection);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');

  return restored;
}

const proof = (activity: Activity, field: string) => activity.getCalculationEvidence()?.aggregations?.find(item => item.family === field && item.provenance === 'calculated');
const eventMean = (first: Activity, second: Activity, field: string) => ActivityUtilities.getSummaryStatsForActivities([first, second]).find(stat => stat.getType() === field)?.getValue();

it.each([
  ['Grade', -6, 9], ['Grade Smooth', -6, 9], ['Altitude', -6, 9], ['Air Power', 20, 32], ['Temperature', 3, 6], ['Heart Rate', 100, 140], ['Cadence', 70, 80], ['Speed', 4, 6], ['Power', 100, 200]
] as const)('retains the receiver’s own %s evidence and replaces it only with actual incoming measurements', (type, value, replacement) => {
  const field = `Average ${type.replace(' Smooth', '')}`;
  const receiver = open(recording(0, type, value, 3), selected), donor = open(recording(0, type, replacement, 6), selected);
  const peer = recording(10000, type, replacement, 6);
  const retained = proof(receiver, field), before = receiver.getStat(field), expected = eventMean(receiver, peer, field), donorBefore = donor.toJSON();
  expect(retained?.denominator).toBeGreaterThan(0);
  receiver.transferStreamsFrom(donor);
  expect(donor.toJSON()).toEqual(donorBefore);
  expect(receiver.getStat(field)).toBe(before);

  for (const candidate of [receiver, receiver.clone(), open(receiver), open(receiver, selected)]) {
    expect(proof(candidate, field)).toEqual(retained);
    expect(candidate.getStat(field)?.getValue()).toBe(value);
    expect(eventMean(candidate, peer, field)).toBe(expected);
  }

  receiver.transferStreamsFrom(recording(0, type, replacement, 6));
  expect(receiver.getStat(field)?.getValue()).toBe(replacement);
  expect(proof(receiver, field)).toEqual(proof(peer, field));
  receiver.addStat(DynamicDataLoader.getDataInstanceFromDataType(field, replacement));
  receiver.transferStreamsFrom(donor);
  expect(receiver.getStat(field)?.getValue()).toBe(replacement);
  expect(isGeneratedStat(receiver, field)).toBe(false);
  expect(proof(receiver, field)).toBeUndefined();
});

function powerActivity(value: number, durationMs: number, offset = 0) {
  const activity = new Activity(new Date(offset), new Date(offset + 100000), ActivityTypes.Cycling, new Creator('Synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  activity.addStat(new DataTimerTime(100));
  activity.addStat(new DataDuration(100));
  activity.addStream(Stream.fromSamples('Power', [{ time: 0.125, value, evidence: { interval: { direction: 'starting', durationMs } } }]));
  activity.addStream(Stream.fromSamples('EVPE', [{ time: 100.125, value: 7 }]));
  activity.recalculate();

  return activity;
}

it.each([0, 100])('retains receiver power integrals and the fractional rolling tail after unrelated transfer (%s W)', watts => {
  const receiver = open(powerActivity(watts, 45995), selected), donor = open(powerActivity(170, 61000), selected), peer = powerActivity(300, 60000, 100000);
  const tail = receiver.toJSON().recording?.calculationState?.powerRollingTails;
  const mean = proof(receiver, DataPowerAvg.type), normalized = proof(receiver, DataPowerNormalized.type);
  expect(mean?.denominator).toBe(45995);
  expect(normalized?.denominator).toBe(17);
  receiver.transferStreamsFrom(donor);

  for (const candidate of [receiver, open(receiver), receiver.clone(), open(receiver, selected)]) {
    expect(candidate.toJSON().recording?.calculationState?.powerRollingTails).toEqual(tail);
    expect(proof(candidate, DataPowerAvg.type)).toEqual(mean);
    expect(proof(candidate, DataPowerNormalized.type)).toEqual(normalized);
    expect(eventMean(candidate, peer, DataPowerAvg.type)).toBeCloseTo((watts * 45995 + 300 * 60000) / (45995 + 60000), 10);
    expect(eventMean(candidate, peer, DataPowerNormalized.type)).toBeCloseTo(((watts ** 4 * 17 + 300 ** 4 * 31) / 48) ** 0.25, 10);
  }
});
