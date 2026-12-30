import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { Creator } from '../../creators/creator';
import { DataAltitude } from '../../data/data.altitude';
import { DataDistance } from '../../data/data.distance';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStartEvent } from '../../data/data.start-event';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import type { NativeSample } from '../../streams/native-stream';
import { Stream } from '../../streams/stream';
import { isNativeStream } from '../../streams/stream-views';
import { explicitMeasurementBounds } from '../../streams/recording-clock';
import { visitTerrainGrade } from './distance-intervals';
import { nativeGradeFromDistance } from './native-terrain';
import { ActivityUtilities } from './activity.utilities';
import type { NativeDistanceRecording } from './native-movement-intervals';

const cases = [
  { name: 'touching fractional sections', start: 0.25, period: 1000.25, gap: 0, stationaryTail: false },
  { name: 'fractional gap', start: 0.25, period: 1000.25, gap: 0.125, stationaryTail: false },
  { name: 'touching sections with a skipped stationary tail', start: 0.25, period: 1000.25, gap: 0, stationaryTail: true },
  { name: 'touching grid-aligned sections', start: 0, period: 1000, gap: 0, stationaryTail: false }
];

it.each(cases)('builds exact grade samples and interval boundaries for $name', ({ start, period, gap, stationaryTail }) => {
  const boundary = start + 2 * period, opening = boundary + gap, end = opening + 2 * period;
  const activity = new Activity(new Date(0), new Date(Math.ceil(end)), ActivityTypes.Running, new Creator('Test'));

  const altitude = Stream.fromSamples(DataAltitude.type, [
    { id: 'a', time: start, value: 100 },
    { id: 'b', time: start + period, value: 101 },
    { id: 'close', time: boundary, value: 103 },
    ...(gap ? [{ id: 'open', time: opening, value: 103 }] : []),
    { id: 'c', time: opening + period, value: 102 },
    { id: 'd', time: end, value: 100 }
  ]);

  const firstMeters = stationaryTail ? 0 : 10;

  const distance: NativeDistanceRecording = {
    bounds: { start: 0, end }, geographic: false, sourceInterval: true,
    steps: [
      { start, end: start + period, meters: 10, id: 0 },
      { start: start + period, end: boundary, meters: firstMeters, id: 1 },
      { start: opening, end: opening + period, meters: 10, id: 2, breakBefore: true },
      { start: opening + period, end, meters: 10, id: 3 }
    ]
  };

  const expectedRaw = stationaryTail ? [10, -10, -20] : [10, 20, -10, -20];
  const expectedSmooth: number[] = [];

  const sections = [
    [{ distance: 0, altitude: 100 }, { distance: 10, altitude: 101 }, { distance: 10 + firstMeters, altitude: 103 }],
    [{ distance: 0, altitude: 103 }, { distance: 10, altitude: 102 }, { distance: 20, altitude: 100 }]
  ];

  // Each known section has its own existing filter recurrence.
  for (const section of sections) visitTerrainGrade(section, (_index, _grade, filtered) => expectedSmooth.push(filtered));

  const rows = [
    { id: 'a', time: start },
    ...(stationaryTail ? [] : [{ id: 'b', time: start + period }]),
    { id: gap ? 'open' : 'close', time: opening },
    { id: 'c', time: opening + period }
  ];

  const breaks = !gap && !stationaryTail ? [{ start: opening, end: opening }] : undefined;

  const expectedSamples = (values: readonly number[]): NativeSample[] => rows.map((row, index) => ({
    ...row, value: values[index], origin: 'calculated', validity: 'valid',
    evidence: { interval: { direction: 'starting', durationMs: period } }
  }));

  for (const smooth of [false, true]) {
    const streams = nativeGradeFromDistance(activity, { source: altitude, smooth: false }, distance, smooth);

    expect(streams.map(stream => stream.type)).toEqual(smooth ? [DataGrade.type, DataGradeSmooth.type] : [DataGrade.type]);

    for (const [index, stream] of streams.entries()) {
      const restored = Stream.fromNativeJSON(JSON.parse(JSON.stringify(stream.toJSON({ format: 'native' }))));
      const expected = expectedSamples(index === 0 ? expectedRaw : expectedSmooth);

      for (const candidate of [stream, restored]) {
        expect(candidate.getSamples()).toEqual(expected);
        expect(candidate.getNativeTimingEvidence()?.discontinuities).toEqual(breaks);
        expect(candidate.getNativeTimingEvidence()?.activityBounds).toEqual(distance.bounds);
        expect(candidate.getSamples().map(sample => explicitMeasurementBounds(sample))).toEqual(rows.map(row => ({ start: row.time, end: row.time + period })));
        expect(candidate.getIntervalSupport()).toEqual(start === 0 ? { direction: 'starting', durations: [1, 1, 1, 1, null] } : undefined);
      }

      expect(restored.getData()).toEqual(stream.getData());
      expect(restored.toJSON({ format: 'native' })).toEqual(stream.toJSON({ format: 'native' }));
    }
  }
});

it.each([false, true])('emits a shared grade break only when the prior emitted interval touches the restart (stationary tail=%s)', stationaryTail => {
  const activity = new Activity(new Date(0), new Date(5000), ActivityTypes.Running, new Creator('Test'),
    new ActivityParsingOptions({ generateUnitStreams: false, streams: { smooth: { altitudeSmooth: false, grade: true, gradeSmooth: true } } }));

  const distances = stationaryTail ? [0, 3, 6, 6, 9, 12] : [0, 3, 6, 9, 12, 15];
  activity.addStreams([
    Stream.fromSamples(DataDistance.type, distances.map((value, index) => ({ time: index * 1000, value }))),
    Stream.fromSamples(DataAltitude.type, distances.map((_value, index) => ({ id: `height-${index}`, time: index * 1000, value: 100 + index })))
  ]);
  activity.setAllEvents([new DataStopEvent(3), new DataStartEvent(3)]);
  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

  const ids = stationaryTail ? [0, 1, 3, 4] : [0, 1, 2, 3, 4];
  const discontinuities = stationaryTail ? undefined : [{ start: 3000, end: 3000 }];

  for (const type of [DataGrade.type, DataGradeSmooth.type]) {
    const stream = activity.getStream(type);

    if (!isNativeStream(stream)) throw new Error('Expected native grade stream');
    expect(stream.getSamples().map(sample => sample.id)).toEqual(ids.map(index => `height-${index}`));
    expect(stream.getSamples().map(sample => explicitMeasurementBounds(sample))).toEqual(ids.map(index => ({ start: index * 1000, end: (index + 1) * 1000 })));
    expect(stream.getNativeTimingEvidence()?.discontinuities).toEqual(discontinuities);
  }
});
