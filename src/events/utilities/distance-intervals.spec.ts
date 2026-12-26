import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { recordingTimeline, setRecordingTimeline, setRowBoundsOnClock } from '../../activities/activity-recording-timeline';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { Stream, StreamIntervalSupport } from '../../streams/stream';
import type { StreamInterface } from '../../streams/stream.interface';
import { isNativeStream } from '../../streams/stream-views';
import { DataDuration } from '../../data/data.duration';
import { DataDistance } from '../../data/data.distance';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataMovingTime } from '../../data/data.moving-time';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStopAllEvent } from '../../data/data.stop-all-event';
import { DataJumpEvent } from '../../data/data.jump-event';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataPowerWork } from '../../data/data.power-work';
import { DataCadenceAvg } from '../../data/data.cadence-avg';
import { DataHeartRateAvg } from '../../data/data.heart-rate-avg';
import { DataSpeedAvg } from '../../data/data.speed-avg';
import { DynamicDataLoader } from '../../data/data.store';
import { isGeneratedStat } from '../../stats/generated-stat-ownership';
import { Lap } from '../../laps/lap';
import { LapTypes } from '../../laps/lap.types';
import { ActivityUtilities } from './activity.utilities';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { runningPaceSupport } from './native-running-pace';
import { nativeMeasurementTiming } from './native-measurement-timing';
import { WeightedMean } from './compensated-sum';
import { shiftRecordingTime } from '../../streams/recording-clock';
import {
  adjustedSpeedFromGrade,
  gradeFromDistance,
  gradeSamplesForSpeed,
  intervalAverage,
  movingSeconds,
  speedFromDistance
} from './distance-intervals';

const sparse = (end: number, points: number[][]) => {
  const values: (number | null)[] = Array(end + 1).fill(null);
  points.forEach(([time, value]) => (values[time] = value));
  return values;
};
const make = (distance: (number | null)[], grade = false) => {
  const seconds = distance.length - 1;
  const a = new Activity(
    new Date(0),
    new Date(seconds * 1000),
    ActivityTypes.Cycling,
    new Creator('Synthetic'),
    new ActivityParsingOptions({
      generateUnitStreams: true,
      streams: { smooth: { altitudeSmooth: false, grade, gradeSmooth: grade } }
    })
  );
  a.addStat(new DataDuration(seconds));
  a.addStat(new DataTimerTime(seconds));
  a.addStream(new Stream('Distance', [...distance]));
  a.addStream(new Stream('Heart Rate', Array(distance.length).fill(140)));
  a.addStream(
    new Stream(
      'Latitude',
      Array.from({ length: distance.length }, (_, i) => 10 + i * 0.00001)
    )
  );
  a.addStream(new Stream('Longitude', Array(distance.length).fill(30)));
  return a;
};
const value = (a: Activity, type: string) => a.getStat(type)?.getValue();

const structuralProvider = (backing: Stream, jsonEvidence: boolean): StreamInterface => {
  return {
    type: backing.type,
    useFilter(filter) {
      backing.useFilter(filter);

      return this;
    },
    clearFilters() {
      backing.clearFilters();

      return this;
    },
    hasFilter: () => backing.hasFilter(),
    getData: backing.getData.bind(backing),
    setData(values) {
      backing.setData(values);

      return this;
    },
    getIntervalSupport: () => jsonEvidence ? backing.getIntervalSupport() : backing.getUnfilteredIntervalSupport(),
    getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
    getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
    isExportable: () => backing.isExportable(),
    toJSON: () => jsonEvidence ? backing.toJSON() : { type: backing.type, data: backing.toJSON().data }
  };
};

describe('distance interval evidence', () => {
  it('retains supported adjusted-speed weights beside an unsupported stationary crop boundary', () => {
    const speed = new Stream('Speed', [0, 2, 2], {
      direction: 'ending',
      durations: [null, 1, 1]
    });
    const grade = new Stream('Grade', [0, 0, null], {
      direction: 'starting',
      durations: [1, 1, null]
    });
    const adjusted = adjustedSpeedFromGrade(speed, grade);
    expect(adjusted.getData()[0]).toBe(0);
    expect(adjusted.getIntervalSupport()).toEqual({ direction: 'ending', durations: [null, 1, 1] });
    expect(intervalAverage(adjusted)).toBe(adjusted.getData()[1]);
    const json = JSON.parse(JSON.stringify(adjusted.toJSON()));
    expect(intervalAverage(new Stream(json.type, json.data, json.intervalSupport))).toBe(intervalAverage(adjusted));
    expect(speed.getData()).toEqual([0, 2, 2]);
  });

  it.each([false, true])('preserves structural interval support through attachment, named clone and shaping (JSON evidence=%s)', jsonEvidence => {
    const raw = [null, 10, null, 20];
    const weights = { direction: 'ending' as const, durations: [null, 1, null, 2] };
    delete raw[2];
    const backing = new Stream('Speed', raw, weights);

    const provider = structuralProvider(backing, jsonEvidence);

    const makeActivity = () => new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const first = makeActivity(), second = makeActivity();
    first.addStream(provider);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    const unfilteredAttachment = makeActivity();
    unfilteredAttachment.addStream(provider);
    expect(intervalAverage(unfilteredAttachment.getStream('Speed'))).toBeCloseTo(50 / 3);
    provider.useFilter({ filterData: values => values.map(value => value === null ? null : value * 10) });
    expect(intervalAverage(provider)).toBeUndefined();
    second.addStream(provider);
    const owned = second.getStream('Speed');
    expect(owned).not.toBe(provider);
    expect(owned.getData()).toStrictEqual(raw);
    expect(owned.getIntervalSupport?.()).toEqual(weights);
    expect(owned.getIntervalSupport?.()?.durations).not.toBe(provider.getIntervalSupport?.()?.durations);
    expect(intervalAverage(owned)).toBeCloseTo(50 / 3);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(second);
    expect(value(second, DataSpeedAvg.type)).toBeCloseTo(50 / 3);

    ActivityUtilities.cloneStream(first, 'Speed', 'Altitude');
    const renamed = first.getStream('Altitude');
    expect(renamed.getData()).toStrictEqual(raw);
    expect(renamed.getIntervalSupport?.()).toEqual(weights);
    expect(intervalAverage(renamed)).toBeCloseTo(50 / 3);
    ActivityUtilities.shapeStream('Speed', first, values => values.map(value => value * 2));
    const transformedSpeed = first.getStream('Speed');
    expect(transformedSpeed.getData()).toEqual([null, 20, null, 40]);
    expect(transformedSpeed.getIntervalSupport?.()).toEqual(weights);
    expect(intervalAverage(transformedSpeed)).toBeCloseTo(100 / 3);
    expect(provider.hasFilter()).toBe(true);
    expect(intervalAverage(provider)).toBeUndefined();
    backing.setData([null, 100, null, 200]);
    expect(owned.getData()).toStrictEqual(raw);
    expect(renamed.getData()).toStrictEqual(raw);
    expect(intervalAverage(transformedSpeed)).toBeCloseTo(100 / 3);
  });

  it.each([
    [false, false, false], [true, false, false],
    [false, true, false], [true, true, false],
    [false, true, true], [true, true, true]
  ])('retains structural cadence intervals across preparation (JSON=%s, fill=%s, sparse=%s)', (jsonEvidence, fill, sparseSlot) => {
    const raw = [null, 10, null, 20];

    if (sparseSlot) delete raw[2];
    const weights = { direction: 'ending' as const, durations: [null, 1, null, 2] };
    const backing = new Stream('Cadence', raw, weights);
    const provider = structuralProvider(backing, jsonEvidence);
    const writes = jest.spyOn(provider, 'setData');
    const makeActivity = () => new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const first = makeActivity(), early = makeActivity(), late = makeActivity();
    first.addStream(provider);
    early.addStreams([provider]);

    if (fill) first.addStream(new Stream('Power', [200, 200, 200, 200]));
    ActivityUtilities.addMissingDataToStreams(first);
    late.addStream(provider);
    const earlyCopy = early.getStream('Cadence'), lateCopy = late.getStream('Cadence');
    expect([intervalAverage(provider), intervalAverage(earlyCopy), intervalAverage(lateCopy)]).toEqual(Array(3).fill(50 / 3));
    expect(lateCopy.getData()).toStrictEqual(raw);
    expect(lateCopy.getIntervalSupport?.()).toEqual(weights);
    expect(earlyCopy.getIntervalSupport?.()?.durations).not.toBe(lateCopy.getIntervalSupport?.()?.durations);

    if (!fill && !sparseSlot) expect(writes).not.toHaveBeenCalled();

    if (fill) expect(provider.getData()).toEqual([10, 10, 10, 20]);

    ActivityUtilities.cloneStream(first, 'Cadence', 'Altitude');
    const renamed = first.getStream('Altitude');
    expect(renamed.getData()).toStrictEqual(raw);
    expect(renamed.getIntervalSupport?.()).toEqual(weights);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(first);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(early);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(late);

    for (const activity of [first, early, late]) expect(value(activity, 'Average Cadence')).toBe(17);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    provider.useFilter({ filterData: values => values.map(value => value === null ? null : value * 10) });
    expect(intervalAverage(provider)).toBeUndefined();
    provider.clearFilters();
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);

    if (fill) first.removeStream('Power');
    ActivityUtilities.addMissingDataToStreams(first);
    const afterRemoval = makeActivity();
    afterRemoval.addStream(provider);
    expect(afterRemoval.getStream('Cadence').getData()).toStrictEqual(raw);
    expect(intervalAverage(afterRemoval.getStream('Cadence'))).toBeCloseTo(50 / 3);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);

    if (fill) expect(provider.getData()[0]).toBeNull();

    if (jsonEvidence) first.addDataToStream('Cadence', new Date(1000), 50);
    else provider.setData([null, 50, null, 60]);
    expect(intervalAverage(provider)).toBeUndefined();
    ActivityUtilities.addMissingDataToStreams(first);
    expect(intervalAverage(provider)).toBeUndefined();
    const edited = makeActivity();
    edited.addStream(provider);
    expect(edited.getStream('Cadence').getIntervalSupport?.()).toBeUndefined();
    expect(intervalAverage(earlyCopy)).toBeCloseTo(50 / 3);
    expect(intervalAverage(lateCopy)).toBeCloseTo(50 / 3);
  });

  it('owns structural interval evidence before a provider changes it during preparation', () => {
    const raw = [null, 10, null, 20];
    const weights = { direction: 'ending' as const, durations: [null, 1, null, 2] };
    const backing = new Stream('Cadence', raw);
    const provider = structuralProvider(backing, false);
    provider.getIntervalSupport = () => weights;
    const setData = provider.setData.bind(provider);
    provider.setData = data => {
      weights.durations[1] = null;
      weights.durations[3] = null;

      return setData(data);
    };

    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStreams([provider, new Stream('Power', [200, 200, 200, 200])]);
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(weights.durations).toEqual([null, null, null, null]);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    ActivityUtilities.cloneStream(activity, 'Cadence', 'Altitude');
    expect(activity.getStream('Altitude').getIntervalSupport?.()?.durations).toEqual([null, 1, null, 2]);
    expect(activity.getStream('Altitude').getData()).toEqual(raw);
  });

  it.each(['getter', 'json', 'both'] as const)('recognizes observable structural interval-only edits after preparation (%s)', exposure => {
    const raw = [null, 10, null, 20];
    const originalWeights = { direction: 'ending' as const, durations: [null, 1, null, 2] };
    delete raw[2];
    const backing = new Stream('Cadence', raw);
    const provider = structuralProvider(backing, false);
    const evidence: StreamIntervalSupport = { direction: 'ending', durations: [...originalWeights.durations] };
    let visible = true;
    provider.getIntervalSupport = () => visible && exposure !== 'json' && !provider.hasFilter() ? evidence : undefined;
    provider.toJSON = () => ({ ...backing.toJSON(), intervalSupport: visible && exposure !== 'getter' ? evidence : undefined });
    const setData = provider.setData.bind(provider);
    provider.setData = data => {
      evidence.durations.fill(null);

      return setData(data);
    };

    const makeActivity = () => new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const activity = makeActivity();
    activity.addStreams([provider, new Stream('Power', [200, 200, 200, 200])]);
    const early = makeActivity();
    early.addStream(provider);
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(provider.getData()).toEqual([10, 10, 10, 20]);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    activity.removeStream('Power');
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    expect(evidence.durations).toEqual([null, null, null, null]);

    if (exposure === 'getter') {
      provider.useFilter({ filterData: values => values });
      activity.addStream(new Stream('Power', [200, 200, 200, 200]));
      ActivityUtilities.addMissingDataToStreams(activity);
      activity.removeStream('Power');
      ActivityUtilities.addMissingDataToStreams(activity);
      provider.clearFilters();
      expect(intervalAverage(provider)).toBeCloseTo(50 / 3);
    }

    // Correct only the publicly exposed weights in place, keeping the prepared grid identical.
    evidence.durations[1] = 1;
    evidence.durations[3] = 1;
    const corrected = { direction: 'ending', durations: [null, 1, null, 1] };
    expect(intervalAverage(provider)).toBe(15);
    expect(intervalAverage(new Stream('Cadence', raw, { direction: 'ending', durations: [null, 1, null, 1] }))).toBe(15);
    const late = makeActivity();
    late.addStream(provider);
    const lateCopy = late.getStream('Cadence');
    expect(lateCopy.getData()).toStrictEqual(raw);
    expect(lateCopy.getIntervalSupport?.()).toEqual(corrected);
    expect(intervalAverage(lateCopy)).toBe(15);
    ActivityUtilities.cloneStream(activity, 'Cadence', 'Altitude');
    expect(activity.getStream('Altitude').getIntervalSupport?.()).toEqual(corrected);
    expect(activity.getStream('Altitude').getData()).toStrictEqual(raw);
    expect(intervalAverage(early.getStream('Cadence'))).toBeCloseTo(50 / 3);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(value(activity, 'Average Cadence')).toBe(15);

    provider.useFilter({ filterData: data => data.map(item => item === null ? null : item * 10) });
    expect(intervalAverage(provider)).toBeUndefined();
    const filteredAttachment = makeActivity();
    filteredAttachment.addStream(provider);
    expect(filteredAttachment.getStream('Cadence').getIntervalSupport?.()).toEqual(corrected);
    provider.clearFilters();
    expect(intervalAverage(provider)).toBe(15);

    // A direction-only edit is valid after withdrawing the final ending interval.
    evidence.durations[3] = null;
    expect(intervalAverage(provider)).toBe(10);
    evidence.direction = 'starting';
    const starting = { direction: 'starting', durations: [null, 1, null, null] };
    expect(intervalAverage(provider)).toBe(10);
    activity.addStream(new Stream('Power', [200, 200, 200, 200]));
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(intervalAverage(provider)).toBe(10);
    expect(provider.getData()).toEqual([10, 10, 10, 20]);
    const filledAttachment = makeActivity();
    filledAttachment.addStream(provider);
    expect(filledAttachment.getStream('Cadence').getData()).toStrictEqual(raw);
    expect(filledAttachment.getStream('Cadence').getIntervalSupport?.()).toEqual(starting);

    // A published correction during a true fill must preserve original sparse occupancy as well.
    evidence.direction = 'ending';
    evidence.durations[1] = 1;
    evidence.durations[3] = 1;
    expect(intervalAverage(provider)).toBe(15);
    const correctedDuringFill = makeActivity();
    correctedDuringFill.addStream(provider);
    expect(correctedDuringFill.getStream('Cadence').getData()).toStrictEqual(raw);
    expect(correctedDuringFill.getStream('Cadence').getIntervalSupport?.()).toEqual(corrected);
    activity.removeStream('Power');
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(intervalAverage(provider)).toBe(15);
    expect(intervalAverage(lateCopy)).toBe(15);

    // Republish the same correction after the setter clears it again; then explicitly withdraw it.
    evidence.durations[1] = 1;
    evidence.durations[3] = 1;
    expect(intervalAverage(provider)).toBe(15);
    visible = false;
    expect(intervalAverage(provider)).toBeUndefined();
    const afterRemoval = makeActivity();
    afterRemoval.addStream(provider);
    expect(afterRemoval.getStream('Cadence').getIntervalSupport?.()).toBeUndefined();
    expect(afterRemoval.getStream('Cadence').getData()).toStrictEqual(raw);
  });

  it('uses evidence first published after a filtered preparation when no weights were retained', () => {
    const raw = [null, 10, null, 20];
    const backing = new Stream('Cadence', raw);
    const provider = structuralProvider(backing, false);
    const evidence = { direction: 'ending' as const, durations: [null, 1, null, 1] };
    provider.getIntervalSupport = () => provider.hasFilter() ? undefined : evidence;
    provider.useFilter({ filterData: values => values });
    const activity = new Activity(new Date(0), new Date(3000), ActivityTypes.Cycling, new Creator('Synthetic'));
    activity.addStreams([provider, new Stream('Power', [200, 200, 200, 200])]);
    ActivityUtilities.addMissingDataToStreams(activity);
    expect(provider.getData()).toEqual([10, 10, 10, 20]);
    expect(intervalAverage(provider)).toBeUndefined();
    provider.clearFilters();
    expect(intervalAverage(provider)).toBe(15);
    ActivityUtilities.cloneStream(activity, 'Cadence', 'Altitude');
    expect(activity.getStream('Altitude').getData()).toEqual(raw);
    expect(activity.getStream('Altitude').getIntervalSupport?.()).toEqual(evidence);
  });

  it('uses supported terrain between slower altitude observations without crossing a real gap', () => {
    const a = make(Array.from({ length: 11 }, (_, i) => i * 2));
    const gradeData = sparse(10, [
      [0, 10],
      [8, 20]
    ]);
    const grade = new Stream('Grade', gradeData, {
      direction: 'starting',
      durations: sparse(10, [
        [0, 5],
        [8, 2]
      ])
    });
    expect(gradeSamplesForSpeed(new Stream('Speed', Array(11).fill(2)), grade)).toEqual([
      10,
      10,
      10,
      10,
      10,
      10,
      null,
      null,
      20,
      20,
      20
    ]);
    expect(gradeSamplesForSpeed(speedFromDistance(a, a.getStreamData('Distance')), grade)).toEqual([
      null,
      10,
      10,
      10,
      10,
      10,
      null,
      null,
      null,
      20,
      20
    ]);
    expect(grade.getData()).toEqual(gradeData);
  });

  it('keeps pace TSS available with one-second speed and two-second terrain observations', () => {
    const a = make(Array.from({ length: 61 }, (_, i) => i * 3));
    a.type = ActivityTypes.Running;
    a.parseOptions = new ActivityParsingOptions({
      tss: {
        enableHeuristicFallbacks: false,
        overrides: { functionalThresholdPace: 3 }
      }
    });
    a.addStream(new Stream('Speed', Array(61).fill(3)));
    const grade = new Stream(
      'Grade',
      Array.from({ length: 61 }, (_, i) => (i < 60 && i % 2 === 0 ? 0 : null)),
      {
        direction: 'starting',
        durations: Array.from({ length: 61 }, (_, i) => (i < 60 && i % 2 === 0 ? 2 : null))
      }
    );
    a.addStream(grade);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(value(a, 'Training Stress Score Method')).toBe('PACE');
    expect(value(a, 'Training Stress Score')).toBe(1.7);
    expect(grade.getData().filter(Number.isFinite)).toHaveLength(30);
  });

  it('uses supported sparse speed intervals without manufacturing dense samples for pace TSS', () => {
    const distance = Array.from({ length: 61 }, (_, i) => (i % 2 === 0 ? i * 3 : null));
    const a = make(distance);
    a.type = ActivityTypes.Running;
    a.parseOptions = new ActivityParsingOptions({
      tss: {
        enableHeuristicFallbacks: false,
        overrides: { functionalThresholdPace: 3 }
      }
    });
    a.addStream(speedFromDistance(a, distance));
    gradeFromDistance(a, distance, Array(61).fill(0), false).forEach(stream => a.addStream(stream));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Speed').filter(Number.isFinite)).toHaveLength(30);
    expect(value(a, 'Training Stress Score Method')).toBe('PACE');
    expect(value(a, 'Training Stress Score')).toBe(1.7);
    expect(a.getStreamData('Distance')).toEqual(distance);
  });

  it('pairs generated pace-TSS speed with its own grade interval, including the final interval', () => {
    const a = make(Array.from({ length: 61 }, (_, i) => i * 3));
    a.type = ActivityTypes.Running;
    a.parseOptions = new ActivityParsingOptions({
      tss: {
        enableHeuristicFallbacks: false,
        overrides: { functionalThresholdPace: 3 }
      }
    });
    a.addStream(speedFromDistance(a, a.getStreamData('Distance')));
    // Each grade is attached to the beginning of the interval; speed ends it.
    a.addStream(
      new Stream(
        'Grade',
        Array.from({ length: 61 }, (_, i) => (i < 60 ? (i < 30 ? -10 : 10) : null)),
        {
          direction: 'starting',
          durations: Array.from({ length: 61 }, (_, i) => (i < 60 ? 1 : null))
        }
      )
    );
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    const support = runningPaceSupport(a)!.intervals;
    expect(support).toHaveLength(60);
    expect(support[29]).toMatchObject({ start: 29000, end: 30000, sample: { time: 30000, value: 3 }, grade: -0.1 });
    expect(support[30]).toMatchObject({ start: 30000, end: 31000, sample: { time: 31000, value: 3 }, grade: 0.1 });
    expect(support[59]).toMatchObject({ start: 59000, end: 60000, sample: { time: 60000, value: 3 }, grade: 0.1 });
    expect(value(a, 'Training Stress Score Method')).toBe('PACE');
    expect(value(a, 'Training Stress Score')).toBe(2.6);
  });

  it.each([
    [
      [0, null, 4, null, 8],
      [null, null, 2, null, 2]
    ],
    [
      [null, null, 100, null, 104],
      [null, null, null, null, 2]
    ],
    [
      [null, 100, null],
      [null, null, null]
    ],
    [
      [0, 0, 0],
      [null, 0, 0]
    ],
    [
      [0, 10, 2, 12],
      [null, 10, null, 10]
    ],
    [
      [0, NaN, 4, 6],
      [null, null, null, 2]
    ],
    [
      [0, -1, 4, 6],
      [null, null, null, 2]
    ],
    [
      [null, null, null],
      [null, null, null]
    ]
  ])('derives only supported rates for %j', (distance, expected) => {
    const a = make(distance);
    expect(speedFromDistance(a, distance).getData()).toEqual(expected);
    expect(a.getStreamData('Distance')).toEqual(distance);
  });

  it('weights unequal intervals and requires a supported interval inside a lap', () => {
    const distance = sparse(10, [
      [0, 0],
      [1, 1],
      [10, 19]
    ]);
    const speed = speedFromDistance(make(distance), distance);
    expect(intervalAverage(speed)).toBeCloseTo(1.9);
    expect(intervalAverage(speed, 0, 1)).toBe(1);
    expect(intervalAverage(speed, 1, 10)).toBe(2);
    expect(intervalAverage(speed, 2, 8)).toBeNull();
  });

  it.each([DataStopEvent, DataStopAllEvent])('never joins a pair across %s', Stop => {
    const distance = sparse(60, [
      [0, 0],
      [20, 40],
      [40, 40],
      [60, 80]
    ]);
    const a = make(distance);
    a.setAllEvents([new DataStartEvent(0), new Stop(20), new DataStartEvent(40), new Stop(60)]);
    const speed = speedFromDistance(a, distance);
    expect(speed.getData()[20]).toBe(2);
    expect(speed.getData()[40]).toBeNull();
    expect(speed.getData()[60]).toBe(2);
    expect(movingSeconds(a, speed, 0.5)).toBe(40);
    const spanning = speedFromDistance(
      a,
      sparse(60, [
        [0, 0],
        [60, 80]
      ])
    );
    expect(intervalAverage(spanning)).toBeNull();
    expect(movingSeconds(a, spanning, 0.5)).toBeNull();
  });

  it('keeps explicit zero moving time and distinguishes absent coverage', () => {
    const a = make([0, 0, 0]);
    expect(movingSeconds(a, speedFromDistance(a, [0, 0, 0]), 0.5)).toBe(0);
    expect(movingSeconds(a, speedFromDistance(a, [null, 0, null]), 0.5)).toBeNull();
    a.setAllEvents([new DataStopEvent(-1)]);
    expect(movingSeconds(a, new Stream('Speed', [2, 2, 2]), 0.5)).toBeNull();
  });

  it('invalidates interval weights through the public sample setter and JSON roundtrip', () => {
    const a = make(
      sparse(10, [
        [0, 0],
        [1, 1],
        [10, 19]
      ])
    );
    a.addStream(speedFromDistance(a, a.getStreamData('Distance')));
    a.addDataToStream('Speed', new Date(5000), 10);
    expect(a.getStream('Speed').getIntervalSupport?.()).toBeUndefined();
    expect(a.getStreamData('Speed')[5]).toBe(10);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(value(a, 'Average Speed')).toBeCloseTo(13 / 3);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
    restored.removeStat('Average Speed');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(restored);
    expect(restored.getStat('Average Speed')?.getValue()).toBeCloseTo(13 / 3);
    expect(restored.getStream('Speed').getIntervalSupport?.()).toBeUndefined();
  });

  it('edits original values without persisting a filtered view or reviving stale weights', () => {
    const a = make([0, null, 4]);
    const speed = speedFromDistance(a, a.getStreamData('Distance'));
    a.addStream(speed);
    speed.useFilter({ filterData: data => data.map(v => (v === null ? null : v * 2)) });
    a.addDataToStream('Speed', new Date(1000), 5);
    expect(speed.getData()).toEqual([null, 10, 4]);
    expect(speed.toJSON().data).toEqual([null, 5, 2]);
    speed.clearFilters();
    expect(speed.getIntervalSupport()).toBeUndefined();
  });

  it.each([
    {
      start: 20,
      end: 70,
      moving: 30,
      events: [
        ['Stop ALL Event', 20],
        ['Start Event', 40]
      ]
    },
    {
      start: 50,
      end: 90,
      moving: 30,
      events: [
        ['Stop ALL Event', 0],
        ['Start Event', 10]
      ]
    },
    { start: 60, end: 90, moving: 30, events: [['Start Event', 0]] },
    { start: 0, end: 30, moving: 30, events: [['Start Event', 0]] }
  ])('rebases crop $start–$end and retains the timer state at its start', ({ start, end, moving, events }) => {
    const a = make(Array.from({ length: 101 }, (_, i) => i * 2));
    a.addStream(new Stream('Speed', Array(101).fill(2)));
    const sourceEvents = [
      new DataStartEvent(60),
      new DataStopAllEvent(40),
      new DataStopEvent(100),
      new DataStartEvent(0)
    ];
    const before = sourceEvents.map(event => event.toJSON());
    a.setAllEvents(sourceEvents);
    ActivityUtilities.cropTime(a, new Date(start * 1000), new Date(end * 1000));
    expect(a.getAllEvents().map(event => [event.getType(), event.timestamp])).toEqual(events);
    expect(sourceEvents.map(event => event.toJSON())).toEqual(before);
    expect(a.getStreamData('Distance')[0]).toBe(start * 2);
    expect(movingSeconds(a, a.getStream('Speed'), 0.5)).toBe(moving);
    a.addStat(new DataDuration(moving));
    a.addStat(new DataTimerTime(moving));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(value(a, 'Moving time')).toBe(moving);
    const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(a.toJSON())));
    expect(movingSeconds(restored, restored.getStream('Speed'), 0.5)).toBe(moving);
  });

  it('keeps one-sided crops on the original clock and rebases repeated crops once', () => {
    const a = make(Array.from({ length: 101 }, (_, i) => i));
    a.addStream(new Stream('Speed', Array(101).fill(2)));
    a.setAllEvents([new DataStartEvent(0), new DataStopEvent(40), new DataStartEvent(60), new DataStopEvent(100)]);
    ActivityUtilities.cropTime(a, new Date(20000));
    expect(a.getStreamData('Distance')[0]).toBe(20);
    expect(a.getAllEvents().map(event => event.timestamp)).toEqual([20, 40, 80]);
    ActivityUtilities.cropTime(a, undefined, new Date(70000));
    expect(a.getStreamData('Distance').slice(-1)[0]).toBe(70);
    expect(movingSeconds(a, a.getStream('Speed'), 0.5)).toBe(30);
    ActivityUtilities.cropTime(a, new Date(50000), new Date(70000));
    expect(a.getAllEvents().map(event => [event.getType(), event.timestamp])).toEqual([
      [DataStopEvent.type, 0],
      [DataStartEvent.type, 10]
    ]);
    expect(movingSeconds(a, a.getStream('Speed'), 0.5)).toBe(10);
  });

  it('keeps fractional crop requests on the source sample clock and validates before changing data', () => {
    const a = make(Array.from({ length: 101 }, (_, i) => i));
    a.startDate = new Date(456);
    a.endDate = new Date(100456);
    a.setAllEvents([new DataStartEvent(0), new DataStopEvent(40), new DataStartEvent(60)]);
    ActivityUtilities.cropTime(a, new Date(20956), new Date(70956));
    expect(+a.startDate).toBe(21456);
    expect(+a.endDate).toBe(70956);
    expect(a.getStreamData('Distance')[0]).toBe(21);
    expect(a.getAllEvents().map(event => event.timestamp)).toEqual([19, 39]);
    const before = JSON.stringify(a.toJSON());
    expect(() => ActivityUtilities.cropTime(a, new Date(80000))).toThrow(RangeError);
    expect(JSON.stringify(a.toJSON())).toBe(before);
  });

  it('leaves an omitted crop unchanged and does not extend a crop beyond the original activity', () => {
    const a = make([0, 1, 2]);
    const stream = a.getStream('Distance');
    ActivityUtilities.cropTime(a);
    expect(a.getStream('Distance')).toBe(stream);
    ActivityUtilities.cropTime(a, new Date(-1000), new Date(4000));
    expect(+a.startDate).toBe(0);
    expect(+a.endDate).toBe(2000);
    expect(a.getStreamData('Distance')).toEqual([0, 1, 2]);
  });

  it('crops other timed events without losing their payload or mutating shared event objects', () => {
    const a = make(Array(101).fill(0));
    const jump = new DataJumpEvent(30, { distance: 5, score: 8, height: 1 });
    const outside = new DataJumpEvent(80, { distance: 7, score: 9 });
    a.setAllEvents([jump, outside]);
    ActivityUtilities.cropTime(a, new Date(20000), new Date(70000));
    expect(a.getAllEvents()).toHaveLength(1);
    expect(a.getAllEvents()[0]).toBeInstanceOf(DataJumpEvent);
    expect(a.getAllEvents()[0].toJSON()).toEqual({
      [DataJumpEvent.type]: {
        timestamp: 10,
        jumpData: { distance: 5, score: 8, height: 1 }
      }
    });
    expect(jump.timestamp).toBe(30);
    expect(outside.timestamp).toBe(80);
  });

  it('invalidates interval weights when a caller replaces stream data', () => {
    const a = make([0, null, 4]);
    const speed = speedFromDistance(a, a.getStreamData('Distance'));
    speed.setData([1, 2, 3]);
    expect(intervalAverage(speed)).toBeUndefined();
  });

  it('round-trips interval weights and recalculates the same sparse summaries', () => {
    const a = make(
      sparse(10, [
        [0, 0],
        [1, 1],
        [10, 19]
      ]),
      true
    );
    a.addStream(
      new Stream(
        'Altitude',
        Array.from({ length: 11 }, (_, i) => i)
      )
    );
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    const json = JSON.parse(JSON.stringify(a.toJSON()));
    const restored = EventImporterJSON.getActivityFromJSON(json);
    for (const type of ['Speed', 'Grade', 'Grade Smooth', 'Grade Adjusted Speed']) {
      const stream = a.getStream(type);
      expect(restored.getStream(type).toJSON()).toEqual(stream.toJSON());
      expect(intervalAverage(restored.getStream(type))).toEqual(intervalAverage(stream));
    }
    restored.removeStat('Average Speed');
    restored.removeStat('Moving time');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(restored);
    expect(restored.getStat('Average Speed')?.getValue()).toBe(1.9);
    expect(restored.getStat('Moving time')?.getValue()).toBe(9);
  });

  it('retains crop weights without guessing partial boundary intervals', () => {
    const a = make(
      sparse(10, [
        [0, 0],
        [1, 1],
        [10, 19]
      ])
    );
    a.addStream(speedFromDistance(a, a.getStreamData('Distance')));
    ActivityUtilities.cropTime(a, new Date(1000), new Date(10000));
    expect(intervalAverage(a.getStream('Speed'))).toBe(2);
    expect(a.getStreamData('Speed')[0]).toBe(1); // Source sample retained; crossing weight omitted.
    expect(a.getStream('Speed').getIntervalSupport?.()?.durations[0]).toBeNull();
  });

  it('isolates cached interval evidence from filters, clone and recording replacements', () => {
    const activity = make(sparse(10, [[0, 0], [1, 1], [10, 19]]));
    const speed = speedFromDistance(activity, activity.getStreamData('Distance'));
    activity.addStream(speed);
    expect(intervalAverage(speed)).toBe(1.9);

    speed.useFilter({ filterData: values => {
      values.fill(999);

      return values;
    } });
    expect(intervalAverage(speed)).toBeUndefined();
    ActivityUtilities.cloneStream(activity, 'Speed', 'Grade Adjusted Speed');
    const clone = activity.getStream('Grade Adjusted Speed');
    expect(intervalAverage(clone)).toBe(1.9);
    speed.clearFilters();
    expect(intervalAverage(speed)).toBe(1.9);
    speed.setData([9, 9]);
    expect(intervalAverage(speed)).toBeUndefined();
    expect(intervalAverage(clone)).toBe(1.9);
  });

  it('retains interval clocks through cloning and value-only shaping', () => {
    const a = make(
      sparse(10, [
        [0, 0],
        [1, 1],
        [10, 19]
      ])
    );
    a.addStream(speedFromDistance(a, a.getStreamData('Distance')));
    ActivityUtilities.cloneStream(a, 'Speed', 'Grade Adjusted Speed');
    expect(intervalAverage(a.getStream('Grade Adjusted Speed'))).toBe(1.9);
    ActivityUtilities.shapeStream('Speed', a, values => values.map(value => value * 2));
    expect(intervalAverage(a.getStream('Speed'))).toBe(3.8);
    expect(a.getStreamData('Speed')[2]).toBeNull();
  });

  it('pairs terrain observations without filling either input', () => {
    const distance = sparse(20, [
      [0, 0],
      [5, 10],
      [10, 20],
      [15, 30],
      [20, 40]
    ]);
    const altitude = Array.from({ length: 21 }, (_, i) => i * 0.2);
    const a = make(distance);
    const [grade] = gradeFromDistance(a, distance, altitude, false);
    expect(grade.getData()).toEqual(
      sparse(20, [
        [0, 10],
        [5, 10],
        [10, 10],
        [15, 10]
      ])
    );
    expect(intervalAverage(grade)).toBe(10);
    const speed = speedFromDistance(a, distance);
    const adjusted = adjustedSpeedFromGrade(speed, grade);
    expect(adjusted.getData()).toEqual(
      sparse(20, [
        [5, 2.94],
        [10, 2.94],
        [15, 2.94],
        [20, 2.94]
      ])
    );
    expect(intervalAverage(adjusted)).toBe(2.94);
  });

  it('does not infer flat grade from a stationary or terminal observation', () => {
    const a = make([0, 0, 0]);
    const [grade] = gradeFromDistance(a, [0, 0, 0], [10, 11, 12], false);
    expect(grade.getData()).toEqual([null, null, null]);
    expect(adjustedSpeedFromGrade(new Stream('Speed', [0, 2, null]), grade).getData()).toEqual([0, null, null]);
  });

  it('retains the look-ahead slope across genuine repeated distance readings', () => {
    const distance = [0, 0, 4, 4, 8];
    const a = make(distance);
    const [grade] = gradeFromDistance(a, distance, [0, 0, 0.4, 0.4, 0.8], false);
    expect(grade.getData()).toEqual([10, 10, 10, 10, null]);
    expect(gradeSamplesForSpeed(new Stream('Speed', Array(5).fill(2)), grade)).toEqual([10, 10, 10, 10, 10]);
    expect(a.getStreamData('Distance')).toEqual(distance);
  });

  it('splits grade look-ahead and smoothing at resets and pauses', () => {
    const distance = [0, 10, 0, 10, 20, 30];
    const a = make(distance);
    a.addEvent(new DataStopEvent(4));
    a.addEvent(new DataStartEvent(5));
    const [grade, smooth] = gradeFromDistance(a, distance, [0, 1, 100, 102, 104, 106], true);
    expect(grade.getData()).toEqual([10, null, 20, 20, null, null]);
    expect(smooth.getData()[2]).toBe(20);
  });
});

describe('sparse distance generation and persistence', () => {
  it('preserves missingness, unit masks and all independent timestamps', () => {
    const distance = sparse(60, [
      [5, 100],
      [30, 150],
      [60, 210]
    ]);
    const a = make(distance);
    a.addStream(new Stream('Time', Array(61).fill(999)));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Distance')).toEqual(distance);
    expect(a.getStreamData('Distance in miles').map(Number.isFinite)).toEqual(distance.map(Number.isFinite));
    const json = JSON.parse(JSON.stringify(a.toJSON({ format: 'legacy' })));
    expect(json.streams.filter((s: { type: string }) => s.type === 'Time')).toHaveLength(1);
    expect(json.streams.find((s: { type: string }) => s.type === 'Time').data).toEqual(
      Array.from({ length: 61 }, (_, i) => i)
    );
    expect(a.getStreamData('Heart Rate')).toEqual(Array(61).fill(140));
  });

  it.each([0, 2147483647456])(
    'uses weighted generated summaries at epoch %s without losing boundary intervals',
    epoch => {
      const a = make(
        sparse(10, [
          [0, 0],
          [1, 1],
          [10, 19]
        ])
      );
      a.startDate = new Date(epoch);
      a.endDate = new Date(epoch + 10000);
      a.addLap(new Lap(new Date(epoch), new Date(epoch + 1000), 1, LapTypes.Manual));
      a.addLap(new Lap(new Date(epoch + 1000), new Date(epoch + 10000), 2, LapTypes.Manual));
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
      expect(value(a, 'Average Speed')).toBeCloseTo(1.9);
      expect(a.getLaps().map(lap => lap.getStat('Average Speed')?.getValue())).toEqual([1, 2]);
      expect(a.getLaps().map(lap => lap.getStat('Minimum Speed')?.getValue())).toEqual([1, 2]);
      expect(a.getLaps().map(lap => lap.getStat('Maximum Speed')?.getValue())).toEqual([1, 2]);
      expect(value(a, 'Moving time')).toBe(9); // First interval is below the existing cycling moving threshold.
    }
  );

  it('keeps measured stationary zero and does not fill unavailable movement with timer time', () => {
    const stationary = make([0, 0, 0]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(stationary);
    expect(value(stationary, 'Moving time')).toBe(0);
    const missing = make([null, 100, null]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(missing);
    expect(value(missing, 'Moving time')).toBeUndefined();
    expect(value(missing, 'Average Speed')).toBeUndefined();
  });

  it.each([
    [0, 0],
    [200, 0.4]
  ])('does not equate zero movement with zero work at %s watts', (power, expectedWork) => {
    const a = make([0, 0, 0]);
    a.addStream(new Stream('Power', Array(3).fill(power)));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(value(a, 'Moving time')).toBe(0);
    expect(value(a, 'Power Work')).toBe(expectedWork);
    a.addStat(new DataPowerWork(10));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(value(a, 'Power Work')).toBe(10);
  });

  it('preserves recorded speed, summaries and imported scores across repeated generation', () => {
    const a = make(
      sparse(60, [
        [0, 0],
        [60, 120]
      ])
    );
    a.addStream(new Stream('Speed', Array(61).fill(3)));
    a.addStat(new DataSpeedAvg(4));
    a.addStat(new DataMovingTime(55));
    a.addStat(new DataTrainingStressScore(42));
    for (let i = 0; i < 3; i++) {
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
      expect(a.getStreamData('Speed')).toEqual(Array(61).fill(3));
      expect(value(a, 'Average Speed')).toBe(4);
      expect(value(a, 'Moving time')).toBe(55);
      expect(value(a, 'Training Stress Score')).toBe(42);
      expect(a.getStreamData('Distance')).toEqual(
        sparse(60, [
          [0, 0],
          [60, 120]
        ])
      );
    }
  });

  it('does not invent a GPS position at time zero or replace recorded smoothed grade', () => {
    const a = make([null, null, null, null, null], true);
    a.removeStream('Distance');
    a.getStream('Latitude').setData([null, null, 10, null, 10.0001]);
    a.getStream('Longitude').setData([null, null, 30, null, 30]);
    a.addStream(new Stream('Altitude', [null, null, 100, null, 101]));
    a.addStream(new Stream('Grade Smooth', [null, null, 2, null, 3]));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Distance').slice(0, 3)).toEqual([null, null, 0]);
    expect(a.getStreamData('Speed').slice(0, 3)).toEqual([null, null, null]);
    expect(a.getStreamData('Grade Smooth')).toEqual([null, null, 2, null, 3]);
  });

  it('retains the first GPS point as the distance origin when it is at time zero', () => {
    const a = make([null, null, null]);
    a.removeStream('Distance');
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStreamData('Distance')[0]).toBe(0);
    expect(a.getStreamData('Distance')[2]).toBeGreaterThan(0);
    expect(a.getStat('Distance')?.getValue()).toBe(a.getStreamData('Distance')[2]);
  });

  it('keeps GNSS distance unavailable when position streams have no valid pairs', () => {
    const a = make([null, null, null]);
    a.getStream('Latitude').setData([null, null, null]);
    a.getStream('Longitude').setData([null, null, null]);
    expect(() => ActivityUtilities.generateMissingStreamsAndStatsForActivity(a)).not.toThrow();
    expect(a.getStat('GNSS Distance')).toBeUndefined();
    expect(a.getStreamData('Distance')).toEqual([null, null, null]);
  });

  it.each([
    { name: 'incomplete', laps: [[0, 5, 5]], expected: undefined },
    {
      name: 'overlapping',
      laps: [
        [0, 6, 3],
        [5, 10, 3]
      ],
      expected: undefined
    },
    {
      name: 'missing movement',
      laps: [
        [0, 5, 5],
        [5, 10, null]
      ],
      expected: undefined
    },
    {
      name: 'complete movement',
      laps: [
        [0, 5, 5],
        [5, 10, 5]
      ],
      expected: 10
    },
    {
      name: 'complete stationary',
      laps: [
        [0, 5, 0],
        [5, 10, 0]
      ],
      expected: 0
    }
  ])('requires complete nonoverlapping moving-time evidence: $name', ({ laps, expected }) => {
    const a = make(Array(11).fill(null));
    laps.forEach(([start, end, moving], index) => {
      const lap = new Lap(new Date(start! * 1000), new Date(end! * 1000), index + 1, LapTypes.Manual);
      if (moving !== null) lap.addStat(new DataMovingTime(moving));
      a.addLap(lap);
    });
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
    expect(a.getStat('Moving time')?.getValue()).toBe(expected);
  });

  it('keeps multisport stationary zero and does not publish partial moving totals', () => {
    const first = make([0, 0, 0]),
      second = make([0, 0, 0]);
    [first, second].forEach(activity => ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity));
    first.addStat(new DataMovingTime(0));
    second.addStat(new DataMovingTime(0));
    const total = () =>
      ActivityUtilities.getSummaryStatsForActivities([first, second]).find(s => s.getType() === DataMovingTime.type);
    expect(total()?.getValue()).toBe(0);
    second.removeStat(DataMovingTime.type);
    expect(total()).toBeUndefined();
    first.addStat(new DataMovingTime(1));
    expect(total()).toBeUndefined();
  });
});


it.each([
  ['Cadence', ActivityTypes.Cycling, [80, 100, 200, 0, 120, 150], [80, 150, 105], [80, 100, 91]],
  ['Stroke Rate', ActivityTypes.Rowing, [80, 100, 200, 0, 120, 150], [80, 150, 105], [80, 100, 91]],
  ['Vertical Speed', ActivityTypes.Running, [-3, -1, 7, 0, 2, 9], [-3, 9, 0], [-3, 0, -1625 / 1375]]
] as const)('weights native %s on the active clock and exact lap window', (type, sport, readings, expected, lapExpected) => {
  const activity = new Activity(new Date(0), new Date(4000), sport, new Creator('synthetic'));
  const lap = new Lap(new Date(125), new Date(2500), 1, LapTypes.Manual);
  activity.addLap(lap);
  activity.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]);
  const times = [0, 500, 1000, 2000, 3000, 4000];

  const stream = Stream.fromSamples(type, readings.map((value, i) => ({ time: times[i], value, evidence: i < 5 ?
    { interval: { direction: 'starting', durationMs: times[i + 1] - times[i] } } : undefined })));

  const original = stream.getSamples();
  activity.addStream(stream);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  activity.recalculate();

  for (const copy of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
    const names = ['Minimum ', 'Maximum ', 'Average '].map(prefix => prefix + type);
    expect(names.map(name => copy.getStat<number>(name)?.getValue())).toEqual(expected);
    expect(names.map(name => copy.getLaps()[0].getStat<number>(name)?.getValue())).toEqual(lapExpected.map((value, i) =>
      i === 2 && type === 'Vertical Speed' ? expect.closeTo(value, 9) : value));
    const retained = copy.getStream(type);

    if (!isNativeStream(retained)) throw new Error('Expected native rate recording');
    expect(retained.getSamples()).toEqual(original);
  }
});


it.each([
  ['Cadence', ActivityTypes.Cycling], ['Stroke Rate', ActivityTypes.Rowing]
] as const)('rounds %s once using exact eligible fractional weights at a half boundary', (type, sport) => {
  const cases = [
    { pieces: [[100, 900.1], [20.999999999999996, 900.1]], expected: 60 },
    { pieces: [[100, 900.1], [21, 900.1]], expected: 61 },
    { pieces: [[100, 900.1], [21.000000000000004, 900.1]], expected: 61 },
    { pieces: [[124.99999999999997, 125], [39, 375]], expected: 60 },
    { pieces: [[125, 125], [39, 375]], expected: 61 },
    { pieces: [[125.00000000000001, 125], [39, 375]], expected: 61 }
  ];

  for (const { pieces, expected } of cases) for (const ordered of [pieces, pieces.slice().reverse()]) for (const direction of ['starting', 'ending'] as const) {
    const duration = shiftRecordingTime(ordered[0][1], ordered[1][1]);
    const activity = new Activity(new Date(0), new Date(Math.floor(duration)), sport, new Creator('synthetic'));
    setRecordingTimeline(activity, { originFractionMs: 0, start: 0, end: duration });
    activity.addLap(new Lap(new Date(0), new Date(Math.floor(duration)), 1, LapTypes.Manual));
    let position = 0;

    const stream = Stream.fromSamples(type, ordered.map(([value, durationMs]) => {
      const start = position;
      position = shiftRecordingTime(position, durationMs);

      return { time: direction === 'starting' ? start : position, value, evidence: { interval: { direction, durationMs } } };
    }));

    activity.addStream(stream);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    for (const copy of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
      expect(copy.getStat<number>(`Average ${type}`)?.getValue()).toBe(expected);
      expect(copy.getLaps()[0].getStat<number>(`Average ${type}`)?.getValue()).toBe(expected);
      const retained = copy.getStream(type);

      if (!isNativeStream(retained)) throw new Error('Expected native rate recording');
      expect(retained.getSamples()).toEqual(stream.getSamples());
    }
  }
});

it('retains the positive cadence eligibility when its supported average rounds to zero', () => {
  const activity = new Activity(new Date(0), new Date(1800), ActivityTypes.Cycling, new Creator('synthetic'));
  setRecordingTimeline(activity, { originFractionMs: 0, start: 0, end: 1800.2 });
  activity.addStream(Stream.fromSamples('Cadence', [0.1, 0.2].map((value, i) => ({ time: i * 900.1, value,
    evidence: { interval: { direction: 'starting', durationMs: 900.1 } } }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  expect(activity.getStat<number>('Average Cadence')?.getValue()).toBe(0);
});


it('does not replay the weights of an unambiguous or constant rounded mean', () => {
  const ordinary = new WeightedMean(), constant = new WeightedMean();
  ordinary.add(21, 900.1);
  ordinary.add(100, 1800.2);
  constant.add(60.5, 900.1);
  constant.add(60.5, 125);
  const replay = jest.fn();

  expect(ordinary.rounded(replay)).toBe(74);
  expect(constant.rounded(replay)).toBe(61);
  expect(replay).not.toHaveBeenCalled();
});


it.each([
  ['Cadence', ActivityTypes.Cycling], ['Stroke Rate', ActivityTypes.Rowing], ['Heart Rate', ActivityTypes.Swimming]
] as const)('rounds %s using the exact clipped endpoints at adjacent representable lap boundaries', (type, sport) => {
  const clips = [
    { start: 124.99999999999999, end: 1875, earlier: true, later: false },
    { start: 125, end: 1875, earlier: true, later: true },
    { start: 125.00000000000001, end: 1875, earlier: false, later: true },
    { start: 125, end: 1874.9999999999998, earlier: true, later: false },
    { start: 125, end: 1875.0000000000002, earlier: false, later: true }
  ];

  for (const { start, end, earlier, later } of clips) for (const reverse of [false, true]) for (const direction of ['starting', 'ending'] as const) {
    const activity = new Activity(new Date(0), new Date(2000), sport, new Creator('synthetic'));
    const lap = new Lap(new Date(Math.floor(start)), new Date(Math.floor(end)), 1, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(activity), lap, { start, end });
    activity.addLap(lap);
    const pool = type === 'Heart Rate';

    const stream = Stream.fromSamples(type, [61, 60].map((value, i) => ({
      time: i * 1000 + (direction === 'ending' ? 1000 : 0), value: reverse ? 121 - value : value,
      origin: pool ? 'calculated' as const : 'recorded' as const,
      evidence: { sourceRecordId: i, interval: { direction, durationMs: 1000 } }
    })), pool ? { sourceId: 'fit:length' } : undefined);

    activity.addStream(stream);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    for (const copy of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
      expect(copy.getStat<number>(`Average ${type}`)?.getValue()).toBe(61);
      expect(copy.getLaps()[0].getStat<number>(`Average ${type}`)?.getValue()).toBe((reverse ? later : earlier) ? 61 : 60);
      const retained = copy.getStream(type);

      if (!isNativeStream(retained)) throw new Error('Expected native rate recording');
      expect(retained.getSamples()).toEqual(stream.getSamples());
    }
  }
});


it.each([
  ['Cadence', ActivityTypes.Cycling], ['Stroke Rate', ActivityTypes.Rowing], ['Heart Rate', ActivityTypes.Swimming]
] as const)('resolves %s rounding after cancellation at a displaced lap boundary', (type, sport) => {
  const middle = 1048576, start = 1048451.0000000002;
  const ends = [1048700.9999999995, 1048700.9999999998, 1048701];

  for (const [index, end] of ends.entries()) for (const reverse of [false, true]) {
    const activity = new Activity(new Date(0), new Date(middle + 250), sport, new Creator('synthetic'));
    const lap = new Lap(new Date(Math.floor(start)), new Date(Math.floor(end)), 1, LapTypes.Manual);
    setRowBoundsOnClock(0, recordingTimeline(activity), lap, { start, end });
    activity.addLap(lap);
    const pool = type === 'Heart Rate', readings = reverse ? [81, 60] : [60, 81];

    activity.addStream(Stream.fromSamples(type, readings.map((value, i) => ({
      time: middle - 250 + i * 250, value, origin: pool ? 'calculated' as const : 'recorded' as const,
      evidence: { sourceRecordId: i, interval: { direction: 'starting', durationMs: 250 } }
    })), pool ? { sourceId: 'fit:length' } : undefined));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    for (const copy of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
      expect(copy.getStat<number>(`Average ${type}`)?.getValue()).toBe(71);
      expect(copy.getLaps()[0].getStat<number>(`Average ${type}`)?.getValue()).toBe((reverse ? index <= 1 : index >= 1) ? 71 : 70);
    }
  }
});


it.each([
  ['Cadence', ActivityTypes.Cycling], ['Stroke Rate', ActivityTypes.Rowing], ['Vertical Speed', ActivityTypes.Running]
] as const)('requires omitted %s measurements when a located timer edit changes retained summary support', (type, sport) => {
  const a = new Activity(new Date(0), new Date(5000), sport, new Creator('synthetic'));
  a.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  a.addStream(Stream.fromSamples(type, [20, 70, 20, 20, 20, 20].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples('Heart Rate', [120, 120, 120, 120, 120, 120].map((value, i) => ({ time: i * 1000, value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const fields = ['Average ', 'Minimum ', 'Maximum '].map(prefix => prefix + type);
  const summaries = (target: Activity) => [target, ...target.getLaps()].map(row => fields.map(field => row.getStat(field)?.getValue()));
  const original = summaries(selected);

  for (const candidate of [selected, selected.clone()]) {
    const prior = candidate.toJSON();

    expect(() => candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow(`original ${type} recording`);
    expect(candidate.toJSON()).toEqual(prior);
    expect(() => candidate.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)])).toThrow(RangeError);
    expect(candidate.toJSON()).toEqual(prior);
    candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStartEvent(1)]));
    expect(summaries(candidate)).toEqual(original);

    // A single retained generated extremum still depends on the omitted source.
    for (const row of [candidate, ...candidate.getLaps()]) for (const field of fields.slice(0, 2)) {
      row.addStat(DynamicDataLoader.getDataInstanceFromDataType(field, row.getStat(field)!.getValue()));
      expect(isGeneratedStat(row, field)).toBe(false);
    }

    expect(() => candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow(RangeError);

    // Supplied results do not require measurements for an unrelated timer edit.
    for (const row of [candidate, ...candidate.getLaps()]) row.addStat(DynamicDataLoader.getDataInstanceFromDataType(fields[2], row.getStat(fields[2])!.getValue()));
    candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
    expect(summaries(candidate)).toEqual(original);
  }

  // Actual disposal retires the dependent fields rather than requiring them.
  const disposed = a.clone();
  disposed.editAndRecalculate(() => {
    disposed.removeStream(type);
    disposed.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]);
  });
  expect(disposed.getStat(fields[2])).toBeUndefined();

  // With the original measurements attached the same edit is reproducible.
  a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
  expect(a.getStat<number>(fields[2])?.getValue()).toBe(20);
});


it.each([
  ['Cadence', ActivityTypes.Cycling], ['Stroke Rate', ActivityTypes.Rowing],
  ['Stroke Rate', ActivityTypes.Swimming], ['Vertical Speed', ActivityTypes.Running],
  ['Temperature', ActivityTypes.Cycling], ['Absolute Pressure', ActivityTypes.Running]
] as const)('retains a detached lap %s extremum when a separate active section changes (%s)', (type, sport) => {
  const fields = ['Average ', 'Minimum ', 'Maximum '].map(prefix => prefix + type);
  const maximum = fields[2];
  const pause = [new DataStopEvent(5), new DataStartEvent(7)];
  const otherPause = [...pause, new DataStopEvent(8.25), new DataStartEvent(9.75)];
  const a = new Activity(new Date(0), new Date(12000), sport, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  a.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(7000), new Date(12000), 2, LapTypes.Manual));
  a.setAllEvents(pause);
  a.addStream(Stream.fromSamples(type, Array.from({ length: 13 }, (_, i) => ({ time: i * 1000, value: i === 1 ? 70 : 20 }))));
  a.addStream(Stream.fromSamples('Heart Rate', Array.from({ length: 13 }, (_, i) => ({ time: i * 1000, value: 120 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  const first = a.getLaps()[0];
  expect(isGeneratedStat(first, maximum)).toBe(true);

  for (const row of [a, ...a.getLaps()]) for (const field of fields) {
    if (row === first && field === maximum) continue;
    row.addStat(DynamicDataLoader.getDataInstanceFromDataType(field, row.getStat(field)!.getValue()));
  }

  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  a.editAndRecalculate(() => a.setAllEvents(otherPause));
  expect(first.getStat(maximum)?.getValue()).toBe(70);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [selected, selected.clone(), EventImporterJSON.getActivityFromJSON(selected.toJSON())]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');

    candidate.editAndRecalculate(() => candidate.setAllEvents(otherPause));
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

    for (const copy of [candidate, reopened]) {
      expect(copy.getLaps()[0].getStat(maximum)?.getValue()).toBe(first.getStat(maximum)?.getValue());
      expect(isGeneratedStat(copy.getLaps()[0], maximum)).toBe(true);
      expect(copy.hasStaleCalculations?.()).toBe(false);
    }

    const before = candidate.toJSON();
    expect(() => candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1), new DataStartEvent(2), ...otherPause]))).toThrow(`original ${type} recording`);
    expect(candidate.toJSON()).toEqual(before);
  }
});


it.each(['Temperature', 'Absolute Pressure'])('weights native %s by symmetric eligible pairs and exact lap overlap', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const a = new Activity(new Date(0), new Date(12000), ActivityTypes.Cycling, new Creator('synthetic'));
  const lap = new Lap(new Date(0), new Date(8500), 1, LapTypes.Manual);
  setRowBoundsOnClock(0, recordingTimeline(a), lap, { start: 0, end: 8500.125 });
  a.addLap(lap);
  const times = [...Array.from({ length: 9 }, (_, i) => i * 1000), ...Array.from({ length: 16 }, (_, i) => 8250 + i * 250)];
  const readings = times.map(time => ({ time, value: base + time / 1000 }));
  a.addStream(Stream.fromSamples(type, readings));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  // Each whole pair contributes its endpoint mean. The fractional lap cuts
  // the following pair and keeps only its proportional weight.
  const expected = base + (8000 * 4 + 250 * 8.125 + 250 * 8.375 + .125 * 8.625) / 8500.125;

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(candidate.getStat('Average ' + type)?.getValue()).toBeCloseTo(base + 6, 10);
    expect(candidate.getStat('Minimum ' + type)?.getValue()).toBe(base);
    expect(candidate.getStat('Maximum ' + type)?.getValue()).toBe(base + 12);
    expect(candidate.getLaps()[0].getStat('Average ' + type)?.getValue()).toBeCloseTo(expected, 10);
    expect(candidate.getLaps()[0].getStat('Maximum ' + type)?.getValue()).toBe(base + 8.5);
  }
});


it.each(['Temperature', 'Absolute Pressure'])('keeps native %s extrema and duration authority across tied observations and breaks', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const a = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('synthetic'));
  a.addStream(Stream.fromSamples(type, [
    { time: 0, value: base }, { time: 1000, value: base + 40 },
    { time: 1000, value: base + 10 }, { time: 2000, value: base + 20 }
  ], { discontinuities: [{ start: 1000, end: 1000 }] }));
  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(1)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  expect(a.getStat('Average ' + type)?.getValue()).toBe(base + 15);
  expect(a.getStat('Minimum ' + type)?.getValue()).toBe(base);
  expect(a.getStat('Maximum ' + type)?.getValue()).toBe(base + 40);

  const explicit = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('synthetic'));
  explicit.addStream(Stream.fromSamples(type, [
    { time: 0, value: base + 10 }, { time: 1000, value: base + 10 },
    { time: 2000, value: base + 40, evidence: { interval: { direction: 'ending', durationMs: 1000 } } }
  ]));
  explicit.addStat(DynamicDataLoader.getDataInstanceFromDataType('Minimum ' + type, base));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(explicit);
  expect(explicit.getStat('Average ' + type)?.getValue()).toBe(base + 25);
  expect(explicit.getStat('Minimum ' + type)?.getValue()).toBe(base);
  expect(isGeneratedStat(explicit, 'Minimum ' + type)).toBe(false);
  expect(explicit.getStat('Maximum ' + type)?.getValue()).toBe(base + 40);

  const gap = new Activity(new Date(0), new Date(2000), ActivityTypes.Cycling, new Creator('synthetic'));
  gap.addStream(Stream.fromSamples(type, [
    { time: 0, value: base + 10 }, { time: 1000, value: base + 10 },
    { time: 1200, value: null, evidence: { interval: { direction: 'starting', durationMs: 500 } } }, { time: 2000, value: base + 30 }
  ]));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(gap);
  expect(gap.getStat('Average ' + type)?.getValue()).toBe(base + 10);
  expect(gap.getStat('Maximum ' + type)?.getValue()).toBe(base + 30);
});


it.each(['Temperature', 'Absolute Pressure'])('limits a known environmental %s gap to one period without extending an observation', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const a = new Activity(new Date(0), new Date(750), ActivityTypes.Cycling, new Creator('synthetic'));

  const stream = Stream.fromSamples(type, [0, 1, 3].map((position, i) => ({ time: position * 250, value: base + (i === 2 ? 30 : 10), evidence: { acquisitionPosition: position } })),
    { acquisitionClock: { verified: true, startOffsetMs: 0, periodNumeratorMs: 1000, periodDenominator: 4 } });

  const original = stream.getSamples();
  a.addStream(stream);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  expect(a.getStat('Average ' + type)?.getValue()).toBe(base + 15);
  expect(stream.getSamples()).toEqual(original);
});


it.each(['Temperature', 'Absolute Pressure'])('retains the original %s terminal across a fractional transfer', type => {
  const base = type === 'Temperature' ? 0 : 950, shift = 1000.125;
  const make = (length: number) => new Activity(new Date(0), new Date(length), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));

  for (const isolated of [false, true]) {
    const source = make(2000);

    const values = isolated ? [{ time: 2000, value: base + 40 }] :
      [{ time: 0, value: base + 10 }, { time: 1000, value: base + 20 }, { time: 2000, value: base + 40 }];

    source.addStream(Stream.fromSamples(type, values));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(source);

    for (const mode of ['unpaused', 'restart', 'stop', 'paused']) {
      const target = make(5000), terminal = shift + 2000;
      const pause = mode === 'paused';
      const firstLap = new Lap(new Date(0), new Date(Math.floor(terminal)), 1, LapTypes.Manual);
      const secondLap = new Lap(new Date(Math.floor(terminal)), new Date(5000), 2, LapTypes.Manual);

      setRowBoundsOnClock(0, recordingTimeline(target), firstLap, { start: 0, end: terminal });
      setRowBoundsOnClock(0, recordingTimeline(target), secondLap, { start: terminal, end: 5000 });
      target.addLap(firstLap).addLap(secondLap);

      if (pause) target.setAllEvents([new DataStopEvent((terminal - 250) / 1000), new DataStartEvent((terminal + 250) / 1000)]);

      if (mode === 'restart') target.setAllEvents([new DataStopEvent(terminal / 1000), new DataStartEvent(terminal / 1000)]);

      if (mode === 'stop') target.setAllEvents([new DataStopEvent(terminal / 1000)]);

      target.transferStreamsFrom(source, { alignment: { offsetMs: shift } });
      target.recalculate();
      const mean = pause ? (isolated ? undefined : base + 15) : base + (isolated ? 40 : 22.5);
      const maximum = pause ? (isolated ? undefined : base + 20) : base + 40;
      const onward = make(7000);

      expect(firstLap.getStat('Maximum ' + type)?.getValue()).toBe(isolated ? undefined : base + 20);
      expect(secondLap.getStat('Average ' + type)?.getValue()).toBe(pause ? undefined : base + 40);

      onward.transferStreamsFrom(target.clone(), { alignment: { offsetMs: 125.25 } });
      onward.recalculate();

      for (const activity of [target, EventImporterJSON.getActivityFromJSON(target.toJSON()), onward]) {
        expect(activity.getStat('Average ' + type)?.getValue()).toBe(mean);
        expect(activity.getStat('Maximum ' + type)?.getValue()).toBe(maximum);
      }
    }
  }
});


it.each(['Temperature', 'Absolute Pressure'])('keeps an eligible %s terminal after a point-only crop and onward transfer', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const make = (length: number) => new Activity(new Date(0), new Date(length), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const source = make(2000);
  source.addStream(Stream.fromSamples(type, [10, 20, 40].map((value, i) => ({ time: i * 1000, value: base + value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(source);

  for (const paused of [false, true]) {
    const target = make(5000), lap = new Lap(new Date(3000), new Date(5000), 1, LapTypes.Manual);
    target.addLap(lap);
    target.setAllEvents([new DataStopEvent(2.25), new DataStartEvent(paused ? 3.25 : 3)]);
    target.transferStreamsFrom(source, { alignment: { offsetMs: 1000 } });
    target.recalculate();
    const expected = paused ? undefined : base + 40;

    expect(target.getStat('Average ' + type)?.getValue()).toBe(base + 15);
    expect(target.getStat('Maximum ' + type)?.getValue()).toBe(paused ? base + 20 : base + 40);
    expect(lap.getStat('Average ' + type)?.getValue()).toBe(expected);

    for (const legacy of [false, true]) {
      const cropped = target.clone();

      if (legacy) {
        ActivityUtilities.cropTime(cropped, new Date(3000), new Date(5000));
        cropped.recalculate();
      } else cropped.cropPrecise({ start: 3000, end: 5000 });
      const onward = make(5000);
      onward.transferStreamsFrom(cropped, { alignment: { offsetMs: 1000.125 } });
      onward.recalculate();

      for (const activity of [cropped, onward]) {
        const reopened = EventImporterJSON.getActivityFromJSON(activity.toJSON());

        for (const candidate of [activity, reopened]) {
          const stream = candidate.getStream(type);

          if (!isNativeStream(stream)) throw new Error('Expected native environmental stream');
          expect(stream.getSamples().map(sample => sample.value)).toEqual([base + 40]);
          expect(nativeMeasurementTiming(candidate, stream, undefined, undefined, 'midpoint').intervals).toEqual([]);
          expect(candidate.getStat('Average ' + type)?.getValue()).toBe(expected);
          expect(candidate.getStat('Minimum ' + type)?.getValue()).toBe(expected);
          expect(candidate.getStat('Maximum ' + type)?.getValue()).toBe(expected);
        }
      }
    }
  }
});


it.each(['Temperature', 'Absolute Pressure'])('distinguishes an ordinary stopped %s point from a retained source terminal', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const make = (length: number) => new Activity(new Date(0), new Date(length), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const ordinary = make(6000);
  ordinary.setAllEvents([new DataStopEvent(3), new DataStartEvent(3.5)]);
  ordinary.addStream(Stream.fromSamples(type, [40, 10, 20].map((value, i) => ({ time: 3000 + i * 1000, value: base + value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(ordinary);
  ordinary.cropPrecise({ start: 3000, end: 5000 });
  const shifted = make(8000);
  shifted.transferStreamsFrom(ordinary, { alignment: { offsetMs: 1000.125 } });
  shifted.recalculate();
  expect(shifted.getStat('Average ' + type)?.getValue()).toBe(base + 15);
  expect(shifted.getStat('Minimum ' + type)?.getValue()).toBe(base + 10);
  expect(shifted.getStat('Maximum ' + type)?.getValue()).toBe(base + 20);

  const donor = make(2000);
  donor.addStream(Stream.fromSamples(type, [10, 20, 40].map((value, i) => ({ time: i * 1000, value: base + value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);

  for (const resume of [false, true]) {
    const receiver = make(5000);
    receiver.setAllEvents(resume ? [new DataStopEvent(2.25), new DataStartEvent(3)] : [new DataStopEvent(3), new DataStartEvent(3.5)]);
    receiver.transferStreamsFrom(donor, { alignment: { offsetMs: 1000 } });
    receiver.recalculate();
    receiver.cropPrecise(resume ? { start: 1000, end: 3000 } : { start: 3000, end: 5000 });
    const onward = make(8000);
    onward.transferStreamsFrom(receiver, { alignment: { offsetMs: 1250.25 } });
    onward.recalculate();

    for (const activity of [receiver, EventImporterJSON.getActivityFromJSON(receiver.toJSON()), onward]) {
      expect(activity.getStat('Average ' + type)?.getValue()).toBe(base + (resume ? 15 : 40));
      expect(activity.getStat('Minimum ' + type)?.getValue()).toBe(base + (resume ? 10 : 40));
      expect(activity.getStat('Maximum ' + type)?.getValue()).toBe(base + 40);
    }
  }
});


it.each(['Temperature', 'Absolute Pressure', 'Stamina', 'Air Power', 'Effort Pace'])('refreshes only affected %s summaries when a retained resume is removed', type => {
  const base = type === 'Temperature' ? 0 : 950;
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  a.setAllEvents([new DataStopEvent(1.25), new DataStartEvent(2)]);
  a.addStream(Stream.fromSamples(type, [10, 20, 40].map((value, i) => ({ time: i * 1000, value: base + value }))));
  a.addStream(Stream.fromSamples('Heart Rate', [120, 120, 120, 120, 120, 120].map((value, i) => ({ time: i * 1000, value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.cropPrecise({ start: 0, end: 2000 });
  const early = new Lap(new Date(0), new Date(1250), 1, LapTypes.Manual), full = new Lap(new Date(0), new Date(2000), 2, LapTypes.Manual);
  a.addLap(early).addLap(full);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  const maximum = 'Maximum ' + type;
  const removeResume = (activity: Activity) => activity.setAllEvents(activity.getAllEvents().filter(event => event.getType() !== DataStartEvent.type));

  const maximumUnit = Object.keys(DynamicDataLoader.dataTypeUnitGroups[maximum] ?? {})[0];
  const averageUnit = Object.keys(DynamicDataLoader.dataTypeUnitGroups['Average ' + type] ?? {})[0];
  const convertMaximum = DynamicDataLoader.dataTypeUnitGroups[maximum]?.[maximumUnit];

  if (convertMaximum) expect(a.getStat(maximumUnit)?.getValue()).toBe(convertMaximum(base + 40));

  if (averageUnit) a.addStat(DynamicDataLoader.getDataInstanceFromDataType(averageUnit, 17));
  expect(a.getStat(maximum)?.getValue()).toBe(base + 40);
  expect(full.getStat(maximum)?.getValue()).toBe(base + 40);
  expect(early.getStat(maximum)?.getValue()).toBe(base + 20);
  full.addStat(DynamicDataLoader.getDataInstanceFromDataType(maximum, base + 40));
  const opts = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), opts);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  const original = selected.toJSON();
  expect(() => selected.editAndRecalculate(() => removeResume(selected))).toThrow(`original ${type} recording`);
  expect(selected.toJSON()).toEqual(original);

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');

    candidate.editAndRecalculate(() => removeResume(candidate));
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

    for (const activity of [candidate, reopened]) {
      expect(activity.getStat(maximum)?.getValue()).toBe(base + 20);

      if (convertMaximum) expect(activity.getStat(maximumUnit)?.getValue()).toBe(convertMaximum(base + 20));

      if (averageUnit) {
        expect(activity.getStat(averageUnit)?.getValue()).toBe(17);
        expect(isGeneratedStat(activity, averageUnit)).toBe(false);
      }

      expect(activity.getLaps()[0].getStat(maximum)?.getValue()).toBe(base + 20);
      expect(activity.getLaps()[1].getStat(maximum)?.getValue()).toBe(base + 40);
      expect(isGeneratedStat(activity.getLaps()[1], maximum)).toBe(false);
      expect(activity.hasStaleCalculations?.()).toBe(false);
    }
  }
});


it.each([['Temperature', 22.5], ['Absolute Pressure', 22.5], ['Stamina', 70 / 3]])('preserves detached %s summaries when a retained resume is redundant', (type, mean) => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  a.setAllEvents([new DataStopEvent(2), new DataStartEvent(2)]);
  a.addStream(Stream.fromSamples(type, [10, 20, 40].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples('Heart Rate', [120, 120, 120].map((value, i) => ({ time: i * 1000, value }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.cropPrecise({ start: 0, end: 2000 });
  const opts = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), opts);

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [selected, selected.clone()]) {
    if (!(candidate instanceof Activity)) throw new Error('Expected native activity');
    candidate.editAndRecalculate(() => candidate.setAllEvents(candidate.getAllEvents().filter(event => event.getType() !== DataStartEvent.type)));
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

    for (const activity of [candidate, reopened]) {
      expect(activity.getStat('Average ' + type)?.getValue()).toBe(mean);
      expect(activity.getStat('Minimum ' + type)?.getValue()).toBe(10);
      expect(activity.getStat('Maximum ' + type)?.getValue()).toBe(40);
      expect(isGeneratedStat(activity, 'Maximum ' + type)).toBe(true);
      expect(activity.hasStaleCalculations?.()).toBe(false);
    }
  }
});


it.each(['Stamina', 'Ground Contact Time Percentage'])('summarizes each eligible %s observation at its original time', type => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const first = new Lap(new Date(0), new Date(1800), 1, LapTypes.Manual), second = new Lap(new Date(1800), new Date(5000), 2, LapTypes.Manual);
  a.addLap(first).addLap(second);
  a.setAllEvents([new DataStopEvent(1.95), new DataStartEvent(2.75)]);

  const stream = Stream.fromSamples(type, [
    { time: 0, value: 21 }, { time: 1000, value: 40 },
    { time: 1750.125, value: 7 }, { time: 1750.125, value: 89 },
    { time: 1800, value: 0 }, { time: 2250, value: 99 },
    { time: 3000, value: 90, validity: 'invalid' }, { time: 3500, value: 98, origin: 'calculated' },
    { time: 4000, value: 20 }, { time: 5000, value: 10 }
  ]);

  a.addStream(stream);
  stream.setCompatibilityFill([21, 40, 89, 90, 20, 10]);
  const average = 'Average ' + type, minimum = 'Minimum ' + type, maximum = 'Maximum ' + type;
  second.addStat(DynamicDataLoader.getDataInstanceFromDataType(average, 0));
  const original = stream.getSamples();
  const validZero = type === 'Stamina';
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  for (const candidate of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    const recorded = candidate.getStream(type);

    if (!isNativeStream(recorded)) throw new Error('Expected native observation stream');
    expect(recorded.getSamples()).toEqual(original);
    expect(candidate.getStat(average)?.getValue()).toBe(187 / (validZero ? 7 : 6));
    expect(candidate.getStat(maximum)?.getValue()).toBe(89);
    expect(candidate.getLaps()[0].getStat(average)?.getValue()).toBe(157 / 4);
    expect(candidate.getLaps()[1].getStat(minimum)?.getValue()).toBe(validZero ? 0 : 10);
    expect(candidate.getLaps()[1].getStat(maximum)?.getValue()).toBe(20);
    expect(candidate.getLaps()[1].getStat(average)?.getValue()).toBe(0);
    expect(isGeneratedStat(candidate.getLaps()[1], average)).toBe(false);
  }
});

it('retains detached observation summaries when a timer edit leaves their point membership unchanged', () => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
  const early = new Lap(new Date(0), new Date(2000), 1, LapTypes.Manual);
  a.addLap(early);
  a.addStream(Stream.fromSamples('Stamina', [20, 40, 60, 80, 90, 10].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(new Stream('Heart Rate', [120, 120, 120, 120, 120, 120]));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  const types = ['Minimum Stamina', 'Average Stamina', 'Maximum Stamina'];

  for (const type of types) a.addStat(DynamicDataLoader.getDataInstanceFromDataType(type, a.getStat<number>(type)!.getValue()));
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');

  for (const candidate of [selected, selected.clone()]) {
    candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(3), new DataStartEvent(4)]));
    candidate.editAndRecalculate(() => candidate.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(1.5), ...candidate.getAllEvents()]));
    const reopened = EventImporterJSON.getActivityFromJSON(candidate.toJSON());

    for (const activity of [candidate, reopened]) {
      expect(types.map(type => activity.getLaps()[0].getStat(type)?.getValue())).toEqual([20, 30, 40]);
      expect(types.every(type => isGeneratedStat(activity.getLaps()[0], type))).toBe(true);

      if (!(activity instanceof Activity)) throw new Error('Expected native activity');
      const before = activity.toJSON();
      expect(() => activity.editAndRecalculate(() => activity.setAllEvents([new DataStopEvent(0.5), new DataStartEvent(1.25), ...activity.getAllEvents()]))).toThrow('original Stamina recording');
      expect(activity.toJSON()).toEqual(before);
    }
  }
});


it('filters native altitude by the nearest observed second within active sections', () => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } }
  }));

  a.setAllEvents([new DataStopEvent(2.5), new DataStartEvent(3.5)]);
  const rows = [[0, 0], [1000, 8], [1250, 99], [2000, 12], [3000, 100], [4000, 0], [5000, 4]];
  const heights = Stream.fromSamples('Altitude', rows.map(([time, value]) => ({ time, value })));
  a.addStream(heights);
  a.addStream(Stream.fromSamples('Heart Rate', [120, 120, 120, 120, 120, 120].map((value, i) => ({ time: i * 1000, value }))));
  a.addLap(new Lap(new Date(0), new Date(1250), 1, LapTypes.Manual));
  a.addLap(new Lap(new Date(1250), new Date(5000), 2, LapTypes.Manual));
  const original = heights.getSamples();
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  for (const activity of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(activity.getStat('Starting Altitude')?.getValue()).toBe(0);
    expect(activity.getStat('End Altitude')?.getValue()).toBe(2);
    expect(activity.getStat('Average Altitude')?.getValue()).toBe(2.8);
    expect(activity.getStat('Minimum Altitude')?.getValue()).toBe(0);
    expect(activity.getStat('Maximum Altitude')?.getValue()).toBe(8);
    expect(activity.getStat('Ascent')?.getValue()).toBe(10);
    expect(activity.getStat('Descent')?.getValue()).toBe(0);
    expect(activity.getLaps()[0].getStat('Average Altitude')?.getValue()).toBe(2);
    expect(activity.getLaps()[1].getStat('Average Altitude')?.getValue()).toBeCloseTo(10 / 3, 12);
    const source = activity.getStream('Altitude');

    if (!isNativeStream(source)) throw new Error('Expected native altitude');
    expect(source.getSamples()).toEqual(original);
  }

  const detached = EventImporterJSON.getActivityFromJSON(a.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

  if (!(detached instanceof Activity)) throw new Error('Expected native activity');
  const before = detached.toJSON();

  expect(() => detached.editAndRecalculate(() => detached.setAllEvents([]))).toThrow('original Altitude recording');
  expect(detached.toJSON()).toEqual(before);
});


it.each([[false, false], [true, false], [false, true], [true, true]])('uses an isolated retained restart height without joining its earlier section (smooth=%s, interval=%s)', (smooth, explicit) => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: smooth, grade: false, gradeSmooth: false } }
  }));

  a.setAllEvents([new DataStopEvent(1.25), new DataStartEvent(2)]);
  a.addStream(Stream.fromSamples('Altitude', [10, 20, 40].map((value, i) => ({ time: i * 1000, value,
    evidence: explicit && i === 2 ? { interval: { direction: 'ending' as const, durationMs: 1000 } } : undefined }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.cropPrecise({ start: 0, end: 2000 });

  expect(a.getStat('End Altitude')?.getValue()).toBe(40);
  expect(a.getStat('Maximum Altitude')?.getValue()).toBe(40);
  expect(a.getStat('Ascent')?.getValue()).toBe(smooth ? 5 : 10);

  const reopened = EventImporterJSON.getActivityFromJSON(a.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.editAndRecalculate(() => reopened.setAllEvents(reopened.getAllEvents().filter(event => event.getType() !== DataStartEvent.type)));

  expect(reopened.getStat('End Altitude')?.getValue()).toBe(smooth ? 15 : 20);
  expect(reopened.getStat('Maximum Altitude')?.getValue()).toBe(smooth ? 15 : 20);
  expect(reopened.getStat('Ascent')?.getValue()).toBe(smooth ? 5 : 10);
});


it.each(['counter', 'supplied-smooth'] as const)('preserves the altitude summary source through selection and rejects affected edits (%s)', source => {
  const a = new Activity(new Date(0), new Date(6000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } }
  }));

  const rows = (values: number[]) => values.map((value, i) => ({ time: i * 1000, value }));
  a.addStream(Stream.fromSamples('Altitude', rows([10, 20, 22, 90, 95, 92, 81])));
  a.addStream(Stream.fromSamples('Temperature', rows([15, 15, 15, 15, 15, 15, 15])));
  a.addStream(Stream.fromSamples('Speed', rows([3, 3, 3, 3, 3, 3, 3])));
  a.addStat(new DataDistance(15));
  a.addStat(new DataMovingTime(6));

  if (source === 'counter') a.addStream(Stream.fromSamples('Distance', rows([100, 103, 106, 0, 3, 6, 9])));
  else a.addStream(Stream.fromSamples('Altitude Smooth', rows([100, 110, 120, 130, 140, 150, 160])));
  a.setAllEvents([new DataStopEvent(2.5), new DataStartEvent(3)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  const wire = a.toJSON();
  expect(wire.recording?.calculationState?.altitudeSummarySource).toBe(source);
  const types = ['Altitude', 'Temperature', 'Speed', ...(source === 'counter' ? ['Altitude Smooth'] : [])];
  const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: types } }));
  const reopened = EventImporterJSON.getActivityFromJSON(selected.toJSON());

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  const temperature = reopened.getStream('Temperature');

  if (!(temperature instanceof Stream)) throw new Error('Expected native temperature');
  const average = reopened.getStat('Average Altitude');

  reopened.editAndRecalculate(() => temperature.updateSample(temperature.getSamples()[0].id, 18));
  expect(reopened.getStat('Average Altitude')).toBe(average);
  expect(reopened.getStat('Maximum Temperature')?.getValue()).toBe(18);
  const before = reopened.toJSON();

  expect(() => reopened.editAndRecalculate(() => reopened.setAllEvents([]))).toThrow(source === 'counter' ? 'original Distance recording' : 'original Altitude Smooth recording');
  expect(reopened.toJSON()).toEqual(before);

  delete wire.recording!.calculationState!.altitudeSummarySource;
  const historical = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: types } }));

  if (!(historical instanceof Activity)) throw new Error('Expected native activity');
  const saved = historical.toJSON();

  expect(() => historical.editAndRecalculate(() => historical.setAllEvents([]))).toThrow(source === 'counter' ? 'original Distance recording' : 'original Altitude Smooth recording');
  expect(historical.toJSON()).toEqual(saved);

  Object.assign(wire.recording!.calculationState!, { altitudeSummarySource: 'wrong' });

  expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native altitude summary source');
});


it.each([false, true])('starts a new filtered altitude section at an isolated counter reset (grid=%s)', grid => {
  const a = new Activity(new Date(0), new Date(4000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: true, gradeSmooth: true } }
  }));

  const rows = (values: number[]) => values.map((value, i) => ({ time: i * 1000, value }));
  const path = [5, 10, 15, 20];
  const distance = grid ? new Stream('Distance', path) : Stream.fromSamples('Distance', rows(path));
  const height = Stream.fromSamples('Altitude', rows([100, 101, 102, 200]));
  const original = height.getSamples();
  a.addStream(distance);
  a.addStream(height);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.editAndRecalculate(() => distance.updateSample(distance.getSamples()[3].id, 0));

  for (const activity of [a, a.clone(), EventImporterJSON.getActivityFromJSON(a.toJSON())]) {
    expect(activity.getStat('Starting Altitude')?.getValue()).toBe(100);
    expect(activity.getStat('End Altitude')?.getValue()).toBe(200);
    expect(activity.getStat('Average Altitude')?.getValue()).toBe(125.4375);
    expect(activity.getStat('Maximum Altitude')?.getValue()).toBe(200);
    expect(activity.getStat('Ascent')?.getValue()).toBe(0);
    expect(activity.getStat('Descent')?.getValue()).toBe(0);
    const source = activity.getStream('Altitude');

    if (!isNativeStream(source)) throw new Error('Expected native altitude');
    expect(source.getSamples()).toEqual(original);
  }
});

it('filters resumed altitude independently of the first eligible displacement after a timer pause', () => {
  const a = new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } }
  }));

  a.addStream(Stream.fromSamples('Distance', [0, 3, 6, 9, 12].map((value, i) => ({ time: i * 1000, value }))));
  a.addStream(Stream.fromSamples('Altitude', [[0, 100], [1000, 101], [2600, 102], [3100, 103], [4000, 104]].map(([time, value]) => ({ time, value }))));
  a.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(2.5)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  expect(a.getStat('Average Altitude')?.getValue()).toBe(101.75);
  expect(a.getStat('End Altitude')?.getValue()).toBe(103.5);
  expect(a.getStat('Ascent')?.getValue()).toBe(0);
});


it.each(['pause', 'split', 'reset', 'point break', 'coincident gap', 'overlapping gap', 'coincident split'])('preserves filtered altitude sections after aligned transfer of a %s', kind => {
  const make = (duration: number) => new Activity(new Date(0), new Date(duration), ActivityTypes.Cycling, new Creator('synthetic'),
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } } }));

  const donor = make(5000), target = make(7000), onward = make(9000);
  const heights = [[0, 100], [1000, 101], [2200, 110], [3100, 210], [4000, 214]].map(([time, value]) => ({ time, value }));

  const counter = [0, 3, kind === 'reset' ? 0 : 9, kind === 'reset' ? 3 : 12].map((value, i) => ({
    time: [0, 1000, 3000, 4000][i], value, evidence: kind === 'point break' && i === 2 ? { discontinuityBefore: true } : undefined
  }));

  const gap = kind === 'coincident gap' ? { start: 1500, end: 2100 } : kind === 'overlapping gap' ? { start: 1400, end: 1800 } :
    kind === 'coincident split' ? { start: 1500, end: 1500 } : undefined;

  donor.addStream(Stream.fromSamples('Distance', counter, gap && { discontinuities: [gap] }));
  donor.addStream(Stream.fromSamples('Altitude', heights));
  donor.setAllEvents([new DataStopEvent(1.5), new DataStartEvent(kind === 'split' || kind === 'coincident split' ? 1.5 : 2.1)]);
  donor.recalculate();
  const expectedAscent = kind === 'pause' || kind === 'split' ? 77 : 2;
  const fields = ['Starting Altitude', 'End Altitude', 'Average Altitude', 'Minimum Altitude', 'Maximum Altitude', 'Ascent', 'Descent'];

  const expected = [100, expectedAscent === 77 ? 187 : 212, expectedAscent === 77 ? 131.5 : 146.5, 100,
    expectedAscent === 77 ? 187 : 212, expectedAscent, 0];

  const original = donor.toJSON();
  const whole = make(5000);
  whole.transferStreamsFrom(donor);
  target.transferStreamsFrom(donor, { alignment: { offsetMs: 1000.125 } });
  const selected = EventImporterJSON.getActivityFromJSON(target.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Distance', 'Altitude', 'Altitude Smooth', 'Speed'] } }));

  if (!(selected instanceof Activity)) throw new Error('Expected native activity');
  onward.transferStreamsFrom(selected.clone(), { alignment: { offsetMs: 125 } });
  const cropped = target.clone().cropPrecise({ start: 1000.125, end: 6000.125 });

  for (const result of [donor, whole, target, selected, onward, cropped, EventImporterJSON.getActivityFromJSON(onward.toJSON())]) {
    expect(fields.map(type => result.getStat(type)?.getValue())).toEqual(expected);
    expect(result.getStat('Distance')?.getValue()).toBe(6);
    expect(result.hasStaleCalculations?.()).toBe(false);
  }

  expect(donor.toJSON()).toEqual(original);

  if (kind === 'pause') {
    const source = selected.getStream('Distance');

    if (!(selected instanceof Activity) || !(source instanceof Stream)) throw new Error('Expected native counter activity');
    selected.editAndRecalculate(() => source.updateSample(source.getSamples()[2].id, 0));
    expect(selected.getStat('Ascent')?.getValue()).toBe(2);
    const invalid: ReturnType<Activity['toJSON']> = JSON.parse(JSON.stringify(target.toJSON()));
    const distance = Array.isArray(invalid.streams) ? invalid.streams.find(stream => stream.type === 'Distance') : undefined;
    const pause = distance?.recording?.timing?.discontinuities?.find(range => range.inheritedTimerPause);

    if (!pause) throw new Error('Expected retained timer pause');
    Object.assign(pause, { inheritedTimerPause: false });
    expect(() => EventImporterJSON.getActivityFromJSON(invalid, new ActivityParsingOptions({ streams: { includeTypes: ['Altitude'] } }))).toThrow('Invalid inherited timer pause');
  }
});


it('does not transfer a detached altitude dependency with an unrelated heart-rate recording', () => {
  const create = () => new Activity(new Date(0), new Date(5000), ActivityTypes.Cycling, new Creator('synthetic'), new ActivityParsingOptions({
    generateUnitStreams: false, streams: { smooth: { altitudeSmooth: true, grade: false, gradeSmooth: false } }
  }));

  const donor = create();
  const rows = (values: number[]) => values.map((value, i) => ({ time: i * 1000, value }));
  donor.addStream(Stream.fromSamples('Altitude', rows([10, 20, 50, 51, 52])));
  donor.addStream(Stream.fromSamples('Altitude Smooth', rows([100, 110, 120, 130, 140])));
  donor.addStream(Stream.fromSamples('Heart Rate', rows([120, 120, 120, 120, 120])));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(donor);
  const selected = EventImporterJSON.getActivityFromJSON(donor.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));
  const target = create();
  target.transferStreamsFrom(selected);
  const original = target.toJSON();
  expect(original.recording?.calculationState?.altitudeSummarySource).toBeUndefined();
  const reopened = EventImporterJSON.getActivityFromJSON(original);

  for (const activity of [target, target.clone(), reopened]) {
    if (!(activity instanceof Activity)) throw new Error('Expected native activity');
    activity.editAndRecalculate(() => activity.addStream(Stream.fromSamples('Altitude', rows([0, 5, 10]))));
    expect(activity.getStat('Starting Altitude')?.getValue()).toBe(0);
    expect(activity.getStat('End Altitude')?.getValue()).toBe(6.25);
    expect(activity.hasStaleCalculations()).toBe(false);
  }
});


it.each(['none', 'heart-rate', 'cadence'])('rejects malformed pending timer support before reopening detached native rate summaries (proof=%s)', proof => {
  const a = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('synthetic'));
  a.addLap(new Lap(new Date(0), new Date(3000), 1, LapTypes.Manual));
  a.setAllEvents([new DataStopEvent(3), new DataStartEvent(5)]);
  a.addStream(Stream.fromSamples('Cadence', Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: i % 2 ? 25 : 50 }))));
  a.addStream(Stream.fromSamples('Heart Rate', Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: 120 }))));

  if (proof !== 'heart-rate') a.addStat(new DataHeartRateAvg(120));

  if (proof !== 'cadence') a.addStat(new DataCadenceAvg(38));

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  const selection = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } });
  const selected = EventImporterJSON.getActivityFromJSON(a.toJSON(), selection);

  selected.getAllEvents()[0].setValue(0);
  const wire = selected.toJSON(), pending = wire.recording!.calculationState!.pendingTimerSupport!;
  const [, ...suffix] = pending.split('|');

  expect(pending.startsWith('0,3000;5000,10000')).toBe(true);
  expect(selected.getCalculationEvidence?.()?.aggregations?.some(item => item.family === DataHeartRateAvg.type) ?? false).toBe(proof === 'heart-rate');
  expect(selected.getCalculationEvidence?.()?.aggregations?.some(item => item.family === DataCadenceAvg.type) ?? false).toBe(proof === 'cadence');
  expect(() => EventImporterJSON.getActivityFromJSON(wire).recalculate?.()).toThrow('original Cadence recording');

  for (const invalid of ['0,bad', '0,0', '3000,0', '0,3000;2000,5000', '5000,10000;0,3000', '-1,3000', '0,10001', '0,3000;', '0,3e3', '0,Infinity']) {
    wire.recording!.calculationState!.pendingTimerSupport = [invalid, ...suffix].join('|');
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native timer support');
    expect(() => EventImporterJSON.getActivityFromJSON(wire, selection)).toThrow('Invalid native timer support');
  }

  for (const contradictory of ['6000,6500;7000,10000||5000,6500', '6000,6500;7000,10000||0,5000',
    '6000,6500;7000,10000||0,6250,6500', '6000,6500;7000,10000|6250|0,6500', '0,1000;5000,10000|0|1000']) {
    wire.recording!.calculationState!.pendingTimerSupport = contradictory;
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native timer support');
  }

  for (const valid of ['0,1000;5000,10000|0|0,1000', '0,1000;5000,10000|0', '0,1000|10000|1000']) {
    const state = wire.recording!.calculationState!;
    state.pendingTimerSupport = valid;
    const applied = state.pendingRecordingBounds;

    if (valid === '0,1000;5000,10000|0') {
      // The earlier duration/endpoint-only key remains readable without a
      // newly declared applied clock that requires the corresponding stop.
      expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native applied recording window');
      delete state.pendingRecordingBounds;
    }

    if (proof === 'heart-rate') expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native heart-rate aggregation duration');
    else if (proof === 'cadence') expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native rate aggregation duration');
    else expect(() => EventImporterJSON.getActivityFromJSON(wire)).not.toThrow();
    state.pendingRecordingBounds = applied;
  }
});


it.each([false, true])('accepts pending all-paused and adjacent active sections (adjacent=%s)', adjacent => {
  const a = new Activity(new Date(0), new Date(10000), ActivityTypes.Cycling, new Creator('synthetic'));
  a.addStream(Stream.fromSamples('Cadence', Array.from({ length: 11 }, (_, i) => ({ time: i * 1000, value: 25 + i }))));
  a.setAllEvents(adjacent ? [new DataStopEvent(3), new DataStartEvent(3)] : [new DataStopEvent(0)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);
  a.getAllEvents()[0].setValue(adjacent ? 2 : 1);
  const wire = a.toJSON();
  const pending = wire.recording?.calculationState?.pendingTimerSupport;

  expect(pending?.split('|', 1)[0]).toBe(adjacent ? '0,3000;3000,10000' : '');
  const reopened = EventImporterJSON.getActivityFromJSON(wire);

  if (!(reopened instanceof Activity)) throw new Error('Expected native activity');
  reopened.recalculate();
  a.recalculate();
  expect(reopened.getStat('Average Cadence')?.getValue()).toBe(a.getStat('Average Cadence')?.getValue());
  expect(reopened.hasStaleCalculations()).toBe(false);
});


it.each([false, true])('reopens previous timer support after a public date edit (held=%s)', held => {
  const a = new Activity(new Date(0), new Date(12000), ActivityTypes.Cycling, new Creator('synthetic'));
  a.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]);
  a.addStream(Stream.fromSamples('Cadence', Array.from({ length: 9 }, (_, i) => ({ time: i * 1000, value: i % 2 ? 25 : 50 }))));
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(a);

  if (held) a.endDate.setTime(10500);
  else a.endDate = new Date(10500);
  const wire = a.toJSON();
  const previous = wire.recording?.calculationState?.pendingTimerSupport;

  expect(previous).toBe('0,1000;2000,12000||1000');
  const restored = EventImporterJSON.getActivityFromJSON(wire);

  if (!(restored instanceof Activity)) throw new Error('Expected native activity');
  restored.recalculate();
  a.recalculate();
  expect(restored.getStat('Average Cadence')?.getValue()).toBe(a.getStat('Average Cadence')?.getValue());
  expect(restored.hasStaleCalculations()).toBe(false);
});


it('cannot infer surviving constant rate support from identical selected summaries alone', () => {
  const make = (times: number[]) => {
    const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Swimming, new Creator('synthetic'), new ActivityParsingOptions({ generateUnitStreams: false }));
    activity.addLap(new Lap(new Date(0), new Date(5000), 1, LapTypes.Manual));
    activity.addStream(Stream.fromSamples('Distance', [100, 102, 103, 104, 105, 106].map((value, i) => ({ time: i * 1000, value }))));
    activity.addStream(Stream.fromSamples('Stroke Rate', times.map(time => ({ time, value: 20, evidence: { interval: { direction: 'starting', durationMs: 1000 } } }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    return activity;
  };

  const full = make([0, 1000, 2000, 3000, 4000]), sparseRate = make([1000]);
  const selection = new ActivityParsingOptions({ generateUnitStreams: false, streams: { includeTypes: ['Distance'] } });
  const selected = [full, sparseRate].map(a => EventImporterJSON.getActivityFromJSON(a.toJSON(), selection));

  expect(selected.map(activity => activity.getCalculationEvidence?.()?.aggregations?.find(item => item.family === 'Average Stroke Rate')?.denominator)).toEqual([5000, 1000]);

  const legacy = selected.map(activity => {
    const copy = EventImporterJSON.getActivityFromJSON(activity.toJSON());

    copy.setCalculationEvidence!();

    return copy;
  });

  expect(legacy[0].toJSON()).toEqual(legacy[1].toJSON());

  for (const a of [...selected, ...legacy]) {
    if (!(a instanceof Activity)) throw new Error('Expected native activity');
    const before = a.toJSON();
    expect(() => a.editAndRecalculate(() => a.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]))).toThrow(RangeError);
    expect(a.toJSON()).toEqual(before);
  }

  full.editAndRecalculate(() => full.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
  sparseRate.editAndRecalculate(() => sparseRate.setAllEvents([new DataStopEvent(1), new DataStartEvent(2)]));
  expect(full.getStat('Average Stroke Rate')?.getValue()).toBe(20);
  expect(sparseRate.getStat('Average Stroke Rate')).toBeUndefined();
});
