import { Activity } from '../../../activities/activity';
import { ActivityTypes } from '../../../activities/activity.types';
import { Creator } from '../../../creators/creator';
import { DataHeartRate } from '../../../data/data.heart-rate';
import { Stream } from '../../../streams/stream';
import type { StreamInterface } from '../../../streams/stream.interface';
import { ActivityUtilities } from '../activity.utilities';
import { captureHeartRateCoverageBeforeFill, retainHeartRateCoverageAfterFill, getLegacyHeartRateSamplesWithCoverage } from './hr-observation-coverage';

const make = (values: (number | null)[]) => {
  const activity = new Activity(new Date(0), new Date(10000), ActivityTypes.Walking, new Creator('Synthetic'));
  const stream = activity.createStream(DataHeartRate.type); stream.setData(values); activity.addStream(stream);
  return { activity, stream };
};

describe('private HR observation bounds', () => {
  it.each([false, true])('uses genuine revisionless HR evidence through regeneration and replacement (prepare=%s)', prepare => {
    const activity = new Activity(new Date(0), new Date(3600000), ActivityTypes.Cycling, new Creator('Synthetic'));
    const raw = Array.from({ length: 3601 }, (_, index) => index === 1800 ? 165 : null);
    const backing = new Stream(DataHeartRate.type, raw);

    const provider: StreamInterface = {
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
      getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
      getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
      isExportable: () => backing.isExportable(),
      toJSON: () => backing.toJSON()
    };

    activity.addStreams([provider, new Stream('Cadence', Array(3601).fill(90))]);

    const score = () => {
      ActivityUtilities.getTrainingStressScoreEvaluations(activity);

      return ActivityUtilities.evaluateTrainingStressScoreWithCalibration(activity, {
        maxHeartRate: 190, restingHeartRate: 55, lactateThresholdHR: 165, hrAlgorithm: 'BANISTER'
      }).hr.score;
    };

    for (let repeat = 0; repeat < 2; repeat++) {
      if (prepare) ActivityUtilities.addMissingDataToStreams(activity);
      expect(score()).toBeNull();
    }

    if (prepare) {
      expect(provider.getData()).toEqual(Array(3601).fill(165));
      activity.removeStream('Cadence');
      ActivityUtilities.addMissingDataToStreams(activity);
      expect(provider.getData()).toEqual(raw);
      expect(activity.generateTimeStream().getData(true)).toEqual([1800]);
      expect(score()).toBeNull();
      activity.addStream(new Stream('Cadence', Array(3601).fill(90)));
      ActivityUtilities.addMissingDataToStreams(activity);
      expect(provider.getData()).toEqual(Array(3601).fill(165));
      expect(score()).toBeNull();
    }

    provider.setData(Array(3601).fill(prepare ? 160 : 165));
    expect(score()).toBeGreaterThan(0);

    if (!prepare) expect(score()).toBe(100);
    expect(activity.getStream(DataHeartRate.type)).toBe(provider);

    if (prepare) ActivityUtilities.addMissingDataToStreams(activity);
    expect(score()).toBeGreaterThan(0);
  });
  it.each([[1800, 1800, null], [900, 2700, 50], [0, 3600, 100]] as const)(
    'does not carry extrapolated scoring evidence into a recording clone (%s–%s)', (first, last, expected) => {
      const makeActivity = () => new Activity(new Date(0), new Date(3600000), ActivityTypes.Cycling, new Creator('Synthetic'));
      const activity = makeActivity();
      const raw = Array.from({ length: 3601 }, (_, index) => index >= first && index <= last ? 165 : null);
      const heartRate = new Stream(DataHeartRate.type, raw);
      const cadence = new Stream('Cadence', Array(3601).fill(90));
      activity.addStreams([heartRate, cadence]);
      ActivityUtilities.addMissingDataToStreams(activity);

      const evaluation = (target: Activity) => {
        ActivityUtilities.getTrainingStressScoreEvaluations(target);

        return ActivityUtilities.evaluateTrainingStressScoreWithCalibration(target, {
          maxHeartRate: 190, restingHeartRate: 55, lactateThresholdHR: 165
        }).hr.score;
      };

      expect(evaluation(activity)).toBe(expected);
      const other = makeActivity();
      const clone = heartRate.clone();
      other.addStreams([clone, cadence.clone()]);
      expect(clone.getData()).toEqual(raw);
      expect(evaluation(other)).toBe(expected);
      ActivityUtilities.addMissingDataToStreams(other);
      expect(evaluation(other)).toBe(expected);
      expect(clone.getUnfilteredData()).toEqual(raw);
    }
  );

  it('clips display extrapolation and retains invalid source boundaries without changing displayed data', () => {
    const { activity, stream } = make([null, 165, null, NaN, 165, null]);
    const before = activity.toJSON();
    captureHeartRateCoverageBeforeFill(activity);
    expect(activity.toJSON()).toEqual(before);
    stream.setData([165, 165, 165, 165, 165, 165]);
    retainHeartRateCoverageAfterFill(activity);
    const observations = getLegacyHeartRateSamplesWithCoverage(activity);
    expect(observations).toEqual([{ duration: 1, value: 165 }, { duration: 2, value: 165 },
      { duration: 3, value: NaN }, { duration: 4, value: 165 }]);
    expect(stream.getData()).toEqual(Array(6).fill(165));
    captureHeartRateCoverageBeforeFill(activity);
    expect(getLegacyHeartRateSamplesWithCoverage(activity)).toEqual(observations);
  });

  it('honors replaced caller data and recaptures its bounds on the next fill', () => {
    const { activity, stream } = make([null, 165, null]);
    captureHeartRateCoverageBeforeFill(activity);
    stream.setData([165, 165, 165]); retainHeartRateCoverageAfterFill(activity);
    expect(getLegacyHeartRateSamplesWithCoverage(activity)).toHaveLength(1);
    stream.setData([165, 165, 165]);
    expect(getLegacyHeartRateSamplesWithCoverage(activity)).toHaveLength(3);
    captureHeartRateCoverageBeforeFill(activity);
    expect(getLegacyHeartRateSamplesWithCoverage(activity)).toHaveLength(3);
  });

  it('does not infer observations from entirely missing inputs', () => {
    const { activity, stream } = make([null, null, null]);
    captureHeartRateCoverageBeforeFill(activity);
    stream.setData([165, 165, 165]); retainHeartRateCoverageAfterFill(activity);
    expect(getLegacyHeartRateSamplesWithCoverage(activity)).toEqual([]);
  });
});
