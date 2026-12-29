import { strict as assert } from 'node:assert';
import {
  ActivityParsingOptions,
  ActivityTypes,
  DataDistance,
  DataPower,
  DataPowerAvg,
  DataPowerWork,
  DataTimerTime,
  EventUtilities,
  FileType,
  Privacy,
  SportsLib,
  Stream
} from '@sports-alliance/sports-lib';

const event = SportsLib.importFromJSON(
  {
    name: 'Synthetic edit',
    description: null,
    srcFileType: FileType.GPX,
    isMerge: false,
    privacy: Privacy.Private,
    startDate: 0,
    endDate: 4000,
    stats: {},
    activities: [
      {
        name: 'Synthetic edit',
        type: ActivityTypes.Cycling,
        startDate: 0,
        endDate: 4000,
        powerMeter: false,
        trainer: false,
        creator: { name: 'Synthetic', devices: [] },
        stats: {},
        streams: [],
        laps: [],
        intensityZones: [],
        events: []
      }
    ]
  },
  new ActivityParsingOptions({ generateUnitStreams: false })
);

const activity = event.getFirstActivity();

const power = Stream.fromSamples(DataPower.type, [
  { id: 'a', time: 1000.125, value: 100, evidence: { interval: { direction: 'ending', durationMs: 1000.125 } } },
  { id: 'b', time: 2000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'c', time: 3000.125, value: 300, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
  { id: 'd', time: 4000, value: 100, evidence: { interval: { direction: 'ending', durationMs: 999.875 } } }
]);

activity.addStream(power);

activity.setTimer(new DataTimerTime(4));

activity.setDistance(new DataDistance(40));

EventUtilities.generateStatsForAll(event);

assert.ok(activity.editAndRecalculate);

assert.equal(activity.getStat(DataPowerAvg.type)?.getValue(), 175);

assert.equal(activity.getStat(DataPowerWork.type)?.getValue(), 0.7);

assert.equal(activity.getDistance()?.getValue(), 40);

assert.equal(activity.hasStaleCalculations?.(), false);

const initialSamples = power.getSamples();
const initialRevision = power.getRecordingRevision();
const initialGrid = power.getData();
const initialEvent = event.toJSON();

assert.equal(initialRevision, 0);

assert.throws(
  () =>
    activity.editAndRecalculate!(() => {
      power.updateSample('b', 0);

      assert.equal(power.getSamples().find(sample => sample.id === 'b')?.value, 0);

      power.updateSample('missing-id', 250);
    }),
  /Unknown sample identity/
);

assert.deepEqual(power.getSamples(), initialSamples);

assert.equal(power.getRecordingRevision(), initialRevision);

assert.equal(power.getData(), initialGrid);

assert.deepEqual(event.toJSON(), initialEvent);

assert.equal(activity.getStat(DataPowerAvg.type)?.getValue(), 175);

assert.equal(activity.getStat(DataPowerWork.type)?.getValue(), 0.7);

assert.equal(activity.hasStaleCalculations?.(), false);

activity.editAndRecalculate(() => {
  power.updateSample('b', 0);

  power.updateSample('c', 100);
});

const editedValues = [100, 0, 100, 100];
const editedOrigins = ['recorded', 'edited', 'edited', 'recorded'];

assert.deepEqual(
  power.getSamples(),
  initialSamples.map((sample, index) => ({ ...sample, value: editedValues[index], origin: editedOrigins[index] }))
);

assert.equal(power.getRecordingRevision(), 2);

assert.equal(activity.getStat(DataPowerAvg.type)?.getValue(), 75);

assert.equal(activity.getStat(DataPowerWork.type)?.getValue(), 0.3);

assert.equal(activity.getDistance()?.getValue(), 40);

assert.equal(activity.hasStaleCalculations?.(), false);

power.updateSample('b', 100);

assert.equal(activity.hasStaleCalculations?.(), true);

assert.equal(event.hasStaleCalculations?.(), true);

assert.equal(activity.getStat(DataPowerAvg.type), undefined);

assert.equal(activity.getStat(DataPowerWork.type), undefined);

assert.equal(activity.getDistance()?.getValue(), 40);

const pendingEvent = SportsLib.importFromJSON(JSON.parse(JSON.stringify(event)));
const pendingActivity = pendingEvent.getFirstActivity();
const pendingPower = pendingActivity.getStream(DataPower.type);

assert.ok(pendingPower instanceof Stream && pendingActivity.recalculate && pendingActivity.cropPrecise);

assert.equal(pendingActivity.hasStaleCalculations?.(), true);

assert.equal(pendingActivity.getStat(DataPowerAvg.type), undefined);

assert.deepEqual(pendingPower.getSamples(), power.getSamples());

assert.equal(pendingPower.getRecordingRevision(), 3);

pendingActivity.recalculate();

assert.equal(pendingActivity.getStat(DataPowerAvg.type)?.getValue(), 100);

assert.equal(pendingActivity.getStat(DataPowerWork.type)?.getValue(), 0.4);

assert.equal(pendingActivity.getDistance()?.getValue(), 40);

assert.equal(pendingActivity.hasStaleCalculations?.(), false);

pendingActivity.cropPrecise({ start: 1000.25, end: 3000.125 });

const croppedPower = pendingActivity.getStream(DataPower.type);

assert.ok(croppedPower instanceof Stream);

const croppedSamples = croppedPower.getSamples();

assert.deepEqual(
  croppedSamples.map(({ id, time, value, origin, evidence }) => [id, time, value, origin, evidence?.interval]),
  [
    [
      'b',
      999.875,
      100,
      'edited',
      { direction: 'ending', durationMs: 1000, support: { startOffsetMs: -999.875, endOffsetMs: 0 } }
    ],
    ['c', 1999.875, 100, 'edited', { direction: 'ending', durationMs: 1000 }]
  ]
);

assert.equal(croppedPower.getRecordingRevision(), 4);

assert.deepEqual(pendingActivity.getRecordingTimeline?.(), { originFractionMs: 0.25, start: 0, end: 1999.875 });

assert.equal(pendingActivity.getStat(DataPowerAvg.type)?.getValue(), 100);

assert.equal(pendingActivity.getStat(DataPowerWork.type)?.getValue(), 0.1999875);

assert.equal(pendingActivity.getDistance(), undefined);

assert.equal(pendingActivity.hasStaleCalculations?.(), false);

const saved = pendingEvent.toJSON();

assert.equal(saved.schemaVersion, 1);

assert.equal(saved.activities[0].schemaVersion, 1);

const restoredEvent = SportsLib.importFromJSON(JSON.parse(JSON.stringify(saved)));
const restored = restoredEvent.getFirstActivity();
const restoredPower = restored.getStream(DataPower.type);

assert.ok(restoredPower instanceof Stream);

assert.deepEqual(restoredPower.getSamples(), croppedSamples);

assert.equal(restoredPower.getRecordingRevision(), 4);

assert.deepEqual(restored.getRecordingTimeline?.(), pendingActivity.getRecordingTimeline?.());

assert.equal(restored.getStat(DataPowerAvg.type)?.getValue(), 100);

assert.equal(restored.getStat(DataPowerWork.type)?.getValue(), 0.1999875);

assert.equal(restored.getDistance(), undefined);

assert.equal(restored.hasStaleCalculations?.(), false);

assert.equal(restoredEvent.hasStaleCalculations?.(), false);
