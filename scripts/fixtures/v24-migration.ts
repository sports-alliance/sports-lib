import { strict as assert } from 'node:assert';
import {
  ActivityParsingOptions,
  ActivityTypes,
  DataLatitudeDegrees,
  DataLongitudeDegrees,
  DataPower,
  DataPowerAvg,
  DataTimerTime,
  EventExporterGPX,
  EventImporterJSON,
  EventUtilities,
  FileType,
  Privacy,
  SportsLib,
  Stream,
  type EventInterface,
  type LegacyJSONWarning
} from '@sports-alliance/sports-lib';

const stream = Stream.fromSamples(DataPower.type, [
  { id: 'a', time: 100.125, value: 120 },
  { id: 'b', time: 100.125, value: 140 },
  { id: 'c', time: 400.25, value: 160 },
  { id: 'd', time: 850, value: 0 },
  { id: 'e', time: 1250.125, value: null },
  { id: 'f', time: 1600, value: 100 }
]);

const samples = stream.getSamples(); // Six observations, including the two tied at 100.125 ms
const chart = stream.getData(); // [160, 0, 100]
const quarterSecond = stream.getData({ resolution: 250, aggregation: 'last', fill: 'none' });
// [140, 160, null, 0, null, null, 100]

stream.updateSample('b', 190); // 'a' still has 120 W

const replacement = stream.clone();

replacement.setData([180, 190]); // Intentionally replace the whole recording with a one-second grid

assert.deepEqual(
  samples.map(({ id, time, value }) => [id, time, value]),
  [
    ['a', 100.125, 120],
    ['b', 100.125, 140],
    ['c', 400.25, 160],
    ['d', 850, 0],
    ['e', 1250.125, null],
    ['f', 1600, 100]
  ]
);

assert.deepEqual(chart, [160, 0, 100]);

assert.deepEqual(quarterSecond, [140, 160, null, 0, null, null, 100]);

assert.equal(Reflect.set(chart, 0, 500), false);

assert.equal(Reflect.set(quarterSecond, 0, 500), false);

assert.deepEqual(
  stream.getSamples().map(({ id, time, value }) => [id, time, value]),
  [
    ['a', 100.125, 120],
    ['b', 100.125, 190],
    ['c', 400.25, 160],
    ['d', 850, 0],
    ['e', 1250.125, null],
    ['f', 1600, 100]
  ]
);

assert.deepEqual(
  replacement.getSamples().map(({ id, time, value }) => [id, time, value]),
  [
    [0, 0, 180],
    [1, 1000, 190]
  ]
);

function createRecording(startDate: number, endDate: number) {
  const event = SportsLib.importFromJSON(
    {
      name: 'Synthetic migration',
      description: null,
      srcFileType: FileType.GPX,
      isMerge: false,
      privacy: Privacy.Private,
      startDate,
      endDate,
      stats: {},
      activities: [
        {
          name: 'Synthetic migration',
          type: ActivityTypes.Running,
          startDate,
          endDate,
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
  activity.setTimer(new DataTimerTime((endDate - startDate) / 1000));

  return { event, activity };
}

const { event: sourceEvent, activity: source } = createRecording(10000, 14000);

const sourcePower = Stream.fromSamples(
  DataPower.type,
  [
    { id: 'p0', time: 1000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000.125 } } },
    { id: 'p1', time: 2000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
    { id: 'p2', time: 3000.125, value: 200, evidence: { interval: { direction: 'ending', durationMs: 1000 } } },
    { id: 'p3', time: 4000, value: 200, evidence: { interval: { direction: 'ending', durationMs: 999.875 } } }
  ],
  { sensorId: 'synthetic-power' }
);

const positions = [100.125, 1100.125, 2100.125, 3100.125];

source.addStreams([
  sourcePower,
  Stream.fromSamples(
    DataLatitudeDegrees.type,
    positions.map(time => ({ time, value: 0 })),
    { sensorId: 'synthetic-gps' }
  ),
  Stream.fromSamples(
    DataLongitudeDegrees.type,
    positions.map((time, i) => ({ time, value: i * 0.00001 })),
    { sensorId: 'synthetic-gps' }
  )
]);

EventUtilities.generateStatsForAll(sourceEvent);

if (!source.editAndRecalculate || !source.recalculate || !source.hasStaleCalculations) {
  throw new Error('Editing requires activity lifecycle support');
}

const sourceBeforeEdit = sourceEvent.toJSON();
const originalPower = sourcePower.getSamples();
const initialRevision = sourcePower.getRecordingRevision();

assert.throws(
  () =>
    source.editAndRecalculate!(() => {
      sourcePower.updateSample('p1', 0);
      assert.equal(sourcePower.getSamples().find(sample => sample.id === 'p1')?.value, 0);
      sourcePower.updateSample('missing-id', 250);
    }),
  /Unknown sample identity/
);

assert.deepEqual(sourceEvent.toJSON(), sourceBeforeEdit);

assert.equal(sourcePower.getRecordingRevision(), initialRevision);

assert.deepEqual(sourcePower.getSamples(), originalPower);

const meanAfterFailure = source.getStat(DataPowerAvg.type)?.getValue(); // 200 W

source.editAndRecalculate(() => {
  sourcePower.updateSample('p1', 0);
  sourcePower.updateSample('p2', 100);
});

const meanAfterBatch = source.getStat(DataPowerAvg.type)?.getValue(); // 125 W

assert.equal(meanAfterFailure, 200);

assert.equal(meanAfterBatch, 125);

assert.equal(source.hasStaleCalculations(), false);

sourcePower.updateSample('p1', 100);

const stale = source.hasStaleCalculations(); // true
const pendingMean = source.getStat(DataPowerAvg.type); // undefined

source.recalculate();

const currentMean = source.getStat(DataPowerAvg.type)?.getValue(); // 150 W

assert.equal(stale, true);

assert.equal(pendingMean, undefined);

assert.equal(currentMean, 150);

assert.equal(source.hasStaleCalculations(), false);

const sourceBeforeTransfer = source.toJSON();

const compatible = createRecording(10000, 14000).activity;

if (!compatible.transferStreamsFrom) throw new Error('Transfer requires activity lifecycle support');

compatible.transferStreamsFrom(source); // Replaces this target immediately

const compatiblePower = compatible.getStream(DataPower.type);

assert.ok(compatiblePower instanceof Stream);

assert.deepEqual(compatiblePower.getSamples(), sourcePower.getSamples());

const { event: targetEvent, activity: target } = createRecording(20000, 26000);
const prior = new Stream(DataPower.type, [90, 90, 90, 90, 90, 90]);

target.addStream(prior);

EventUtilities.generateStatsForAll(targetEvent);

if (!target.transferStreamsFrom || !target.getRecordingTimeline || !source.getRecordingTimeline) {
  throw new Error('Transfer requires exact timeline support');
}

const targetBeforeTransfer = target.toJSON();
const targetPriorGrid = prior.getData();

assert.throws(() => target.transferStreamsFrom!(source), /alignment/);

assert.throws(() => target.transferStreamsFrom!(source, { alignment: { offsetMs: 3000 } }), /alignment/);

assert.deepEqual(target.toJSON(), targetBeforeTransfer);

assert.equal(prior.getData(), targetPriorGrid);

const unchangedTarget = target.getStream(DataPower.type) === prior; // true

const from = source.getRecordingTimeline();
const to = target.getRecordingTimeline();
const offsetMs = 1000.125;
const placedStart = to.start + offsetMs;
const placedEnd = placedStart + (from.end - from.start);

if (!Number.isFinite(offsetMs) || placedStart < to.start || placedEnd > to.end) {
  throw new RangeError('Source exceeds the destination window');
}

target.transferStreamsFrom(source, { alignment: { offsetMs } });

const received = target.getStream(DataPower.type);

if (!(received instanceof Stream)) throw new Error('Expected the transferred native recording');

const receivedSamples = received.getSamples();

assert.equal(unchangedTarget, true);

assert.deepEqual(
  receivedSamples.map(({ id, time, value }) => [id, time, value]),
  [
    ['p0', 2000.25, 200],
    ['p1', 3000.25, 100],
    ['p2', 4000.25, 100],
    ['p3', 5000.125, 200]
  ]
);

assert.deepEqual(source.toJSON(), sourceBeforeTransfer);

if (!source.setConfirmedPaceExclusions || !source.editAndRecalculate) {
  throw new Error('Confirmed pace exclusions require activity editing support');
}

source.editAndRecalculate(() => source.setConfirmedPaceExclusions!([{ start: 1000.125, end: 2000.125 }]));

const nativeEvent = sourceEvent.toJSON();
const nativeActivity = source.toJSON();
const reopened = SportsLib.importFromJSON(JSON.parse(JSON.stringify(nativeEvent)));
const reopenedActivity = EventImporterJSON.getActivityFromJSON(nativeActivity);

const warnings: LegacyJSONWarning[] = [];
const legacyEvent = sourceEvent.toJSON({ format: 'legacy', onWarning: warning => warnings.push(warning) });

const standalone = sourcePower.toJSON(); // Historical stream shape
const standaloneNative = sourcePower.toJSON({ format: 'native' });
const reopenedStream = EventImporterJSON.getStreamFromJSON(standaloneNative);

async function exportGpxPair(event: EventInterface) {
  const second = await new EventExporterGPX({ timing: 'second' }).getAsString(event);
  const exact = await new EventExporterGPX({ timing: 'exact' }).getAsString(event);

  return { second, exact };
}

const gpxPair = exportGpxPair(sourceEvent);

assert.equal(nativeEvent.schemaVersion, 1);

assert.equal(nativeActivity.schemaVersion, 1);

assert.deepEqual(reopened.getFirstActivity().getConfirmedPaceExclusions?.(), [{ start: 1000.125, end: 2000.125 }]);

assert.deepEqual(reopenedActivity.getConfirmedPaceExclusions?.(), [{ start: 1000.125, end: 2000.125 }]);

assert.equal(legacyEvent.schemaVersion, undefined);

assert.equal(legacyEvent.activities[0].schemaVersion, undefined);

for (const loss of [
  'timing',
  'sample-identity',
  'source-evidence',
  'interval-support',
  'calculation-evidence',
  'confirmed-exclusions'
]) {
  assert.ok(warnings.some(warning => warning.loss === loss));
}

const legacyRestored = SportsLib.importFromJSON(JSON.parse(JSON.stringify(legacyEvent)));

assert.deepEqual(legacyRestored.getFirstActivity().getConfirmedPaceExclusions?.(), []);

assert.equal(standalone.recording, undefined);

assert.ok(standaloneNative.recording && reopenedStream instanceof Stream);

assert.deepEqual(reopenedStream.getSamples(), sourcePower.getSamples());

void gpxPair.then(({ second, exact }) => {
  assert.equal((second.match(/<power>/g) ?? []).length, 3);

  assert.equal((exact.match(/<power>/g) ?? []).length, 0);

  assert.ok(second.includes('<time>1970-01-01T00:00:11.100125Z</time>'));

  assert.ok(exact.includes('<time>1970-01-01T00:00:11.100125Z</time>'));
});
