import { Activity } from '../../activities/activity';
import { ActivityInterface } from '../../activities/activity.interface';
import { ActivityParsingOptions } from '../../activities/activity-parsing-options';
import { ActivityTypes, ActivityTypesHelper } from '../../activities/activity.types';
import { Creator } from '../../creators/creator';
import { DataEnergy } from '../../data/data.energy';
import { DataFTP } from '../../data/data.ftp';
import { DataGrade } from '../../data/data.grade';
import { DataGradeSmooth } from '../../data/data.grade-smooth';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataPower } from '../../data/data.power';
import { DataPowerIntensityFactor } from '../../data/data.power-intensity-factor';
import { DataPowerNormalized } from '../../data/data.power-normalized';
import { DataSpeed } from '../../data/data.speed';
import { DataTrainingStressScore } from '../../data/data.training-stress-score';
import { DataSwimPace } from '../../data/data.swim-pace';
import { DataTrainingStressScoreMethod, TrainingStressScoreMethod } from '../../data/data.training-stress-score-method';
import { DataVerticalSpeed } from '../../data/data.vertical-speed';
import { DataWeight } from '../../data/data.weight';
import { DataTimerTime } from '../../data/data.timer-time';
import { DataDuration } from '../../data/data.duration';
import { DataStartEvent } from '../../data/data.start-event';
import { DataStopEvent } from '../../data/data.stop-event';
import { DataStopAllEvent } from '../../data/data.stop-all-event';
import { DataEvent } from '../../data/data.event';
import { IntensityZones } from '../../intensity-zones/intensity-zones';
import { ActivityUtilities } from './activity.utilities';
import { TssCalculator, type TssSample } from './tss/tss-calculator';
import * as fs from 'fs';
import * as path from 'path';
import { EventImporterFIT } from '../adapters/importers/fit/fit-importer';
import { EventImporterJSON } from '../adapters/importers/json/importer.json';
import { Stream } from '../../streams/stream';
import { nativeMeasurementTiming, type NativeMeasurementInterval } from './native-measurement-timing';
import { isNativeStream } from '../../streams/stream-internal';
import { inheritedTimerStops, locatedTimerStops } from '../../activities/active-recording-timeline';
import { recordingTimeline } from '../../activities/activity-recording-timeline';
import { resolvedScoringTiming } from './tss/scoring-duration';
import { runningPaceSupport } from './native-running-pace';

const creator = new Creator('test');

function createActivity(type: ActivityTypes, durationSeconds: number, options?: ActivityParsingOptions): Activity {
  const start = new Date('2026-01-01T00:00:00.000Z');
  const end = new Date(start.getTime() + durationSeconds * 1000);
  return new Activity(start, end, type, creator, options);
}

function addNumericStream(activity: Activity, type: string, data: number[]): void {
  const stream = activity.createStream(type);
  stream.setData(data);
  activity.addStream(stream);
}

function addZoneFiveThreshold(activity: Activity, type: string, zone5LowerLimit: number): void {
  const zones = new IntensityZones(type);
  zones.zone1Duration = 0;
  zones.zone2Duration = 0;
  zones.zone3Duration = 0;
  zones.zone4Duration = 0;
  zones.zone5Duration = 0;
  zones.zone5LowerLimit = zone5LowerLimit;
  activity.intensityZones.push(zones);
}

function computeLegacyPowerTssFromSamples(
  samples: Array<{ duration: number; power: number }>,
  ftp: number
): number | null {
  if (!Number.isFinite(ftp) || ftp <= 0) {
    return null;
  }

  const orderedSamples = samples
    .filter(sample => Number.isFinite(sample.duration) && Number.isFinite(sample.power))
    .sort((left, right) => left.duration - right.duration);
  if (!orderedSamples.length) {
    return null;
  }

  const power30sList = orderedSamples.map((sample, index) => {
    if (sample.duration < 30) {
      return null;
    }

    const index30SecAgo = Math.max(
      0,
      orderedSamples.slice(0, index).findIndex(previous => sample.duration - previous.duration < 30)
    );
    const window = orderedSamples.slice(index30SecAgo, index + 1).map(item => item.power);
    const mean = window.reduce((sum, value) => sum + value, 0) / window.length;
    return Number.isNaN(mean) ? null : mean;
  });

  let tss = 0;
  let intensityFactor = 0;
  let normalizedPower = 0;
  let rollPower4Sum = 0;
  let rollPower4Count = 0;

  orderedSamples.forEach((sample, index) => {
    const power30s = power30sList[index];
    if (power30s !== null) {
      rollPower4Sum += Math.pow(power30s, 4);
      rollPower4Count += 1;
    }

    if (rollPower4Count > 0) {
      normalizedPower = Math.pow(rollPower4Sum / rollPower4Count, 0.25);
    }

    intensityFactor = normalizedPower / ftp;
    tss = (100 * (sample.duration - 29) * normalizedPower * intensityFactor) / (ftp * 3600);
  });

  return Number.isFinite(tss) ? tss : null;
}

function getFiniteStreamSamples(
  activity: ActivityInterface,
  streamType: string
): Array<{ duration: number; value: number }> {
  if (!activity.hasStreamData(streamType)) {
    return [];
  }

  return activity
    .getStreamDataByDuration(streamType, true, true)
    .filter(sample => Number.isFinite(sample.time) && Number.isFinite(sample.value))
    .map(sample => ({ duration: sample.time / 1000, value: sample.value as number }));
}

function buildPaceTssSamplesFromActivity(activity: ActivityInterface): TssSample[] {
  // Independent binary-search reference for terrain support, rather than filling the stored stream.
  const terrain = (type: string) => {
    const stream = activity.getAllStreams().find(stream => stream.type === type);
    const evidence = stream?.getIntervalSupport?.();
    const points = getFiniteStreamSamples(activity, type);
    const exact = new Map(points.map(sample => [sample.duration, sample.value / 100]));
    const intervals = evidence ? points.flatMap(sample => {
      const seconds = evidence.durations[sample.duration];
      if (seconds === null) return [];
      const start = sample.duration - (evidence.direction === 'ending' ? seconds : 0);
      return [{ start, end: start + seconds, grade: sample.value / 100 }];
    }) : [];
    return (time: number, start: number, end: number): number | undefined => {
      if (!evidence) return exact.get(time);
      let low = 0, high = intervals.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (intervals[mid].start <= start) low = mid + 1;
        else high = mid;
      }
      const interval = intervals[low - 1];
      return interval && interval.start <= start && interval.end >= end ? interval.grade : undefined;
    };
  };
  const smoothTerrain = terrain(DataGradeSmooth.type), rawTerrain = terrain(DataGrade.type);
  const speedEvidence = activity.getStream(DataSpeed.type).getIntervalSupport?.();
  const verticalSpeedByDuration = new Map<number, number>(
    getFiniteStreamSamples(activity, DataVerticalSpeed.type).map(sample => [sample.duration, sample.value])
  );
  const samples: TssSample[] = [];

  getFiniteStreamSamples(activity, DataSpeed.type).forEach(({ duration, value: speed }) => {
    const verticalSpeed = verticalSpeedByDuration.get(duration);
    const seconds = speedEvidence?.durations[duration];
    const start = speedEvidence ? (seconds == null ? NaN : duration - (speedEvidence.direction === 'ending' ? seconds : 0)) : duration;
    const end = speedEvidence ? start + (seconds ?? NaN) : duration;
    const grade =
      smoothTerrain(duration, start, end) ??
      rawTerrain(duration, start, end) ??
      (speed === 0 ? 0 : verticalSpeed === undefined || speed < 0 ? undefined : verticalSpeed / speed);

    if (grade !== undefined) {
      samples.push({ duration, speed, grade, verticalSpeed });
    }
  });

  return samples;
}

function calculateEnergyCostCorrectedPaceTss(
  samples: TssSample[], thresholdSpeed: number, durationSeconds: number, events: DataEvent[]
): number | null {
  const timer = events.filter(event => [DataStartEvent.type, DataStopEvent.type, DataStopAllEvent.type]
    .includes(event.getType())).slice().sort((left, right) => left.timestamp - right.timestamp);
  const ordered = samples.slice().sort((left, right) => left.duration - right.duration);
  const means: number[] = [];
  for (let index = 29; index < ordered.length; index++) {
    const window = ordered.slice(index - 29, index + 1);
    let running = true;
    for (const event of timer.filter(event => event.timestamp <= window[0].duration)) {
      running = event.getType() === DataStartEvent.type;
    }
    if (!running || timer.some(event => event.timestamp > window[0].duration &&
      event.timestamp <= window[29].duration)) continue;
    if (window.some((sample, offset) => sample.duration !== window[0].duration + offset ||
      !Number.isFinite(sample.speed) || (sample.speed as number) < 0 ||
      (sample.speed !== 0 && !Number.isFinite(sample.grade)))) continue;
    const mean = window.reduce((sum, sample) => {
      if (sample.speed === 0) return sum;
      const grade = Math.min(0.45, Math.max(-0.45, sample.grade as number));
      const cost = 155.4 * grade ** 5 - 30.4 * grade ** 4 - 43.3 * grade ** 3 +
        46.3 * grade ** 2 + 19.5 * grade + 3.6;
      return sum + (sample.speed as number) * cost / 3.6;
    }, 0) / 30;
    means.push(mean);
  }
  if (!means.length) return null;
  const normalizedGradedSpeed = Math.pow(means.reduce((sum, speed) => sum + speed ** 4, 0) / means.length, 0.25);
  return 100 * durationSeconds / 3600 * (normalizedGradedSpeed / thresholdSpeed) ** 2;
}

/** Independently partition the native fixture clocks, then integrate each
 * complete window directly. This checks the production overlap and rolling
 * implementation without using either in the reference calculation. */
function calculateNativePaceReference(activity: ActivityInterface, threshold: number): number | null {
  const speed = activity.getStream(DataSpeed.type);

  if (!isNativeStream(speed)) throw new Error('Expected native speed evidence');
  const timing = nativeMeasurementTiming(activity, speed, undefined, value => value >= 0);

  const layers = [DataGradeSmooth.type, DataGrade.type, DataVerticalSpeed.type].map(type => {
    const stream = activity.getAllStreams().find(item => item.type === type);

    return stream && isNativeStream(stream) ? nativeMeasurementTiming(activity, stream) : undefined;
  });

  const bins = layers.map(layer => layer?.intervals ?? []);
  const boundaries = [...new Set([timing.intervals, ...bins].flatMap(intervals => intervals.flatMap(interval => [interval.start, interval.end])))].sort((a, b) => a - b);
  const stops = locatedTimerStops(activity, timing.sourceTiming), clock = recordingTimeline(activity);

  const find = (intervals: readonly NativeMeasurementInterval[], time: number) => {
    let left = 0, right = intervals.length;

    while (left < right) {
      const middle = (left + right) >>> 1;

      if (intervals[middle].end <= time) left = middle + 1;
      else right = middle;
    }

    return intervals[left]?.start <= time ? intervals[left] : undefined;
  };

  const runs: { start: number; end: number; value: number; rate: NativeMeasurementInterval; layer: number; terrainRun?: number }[][] = [];
  const used = new Set<number>();

  for (let index = 1; index < boundaries.length; index++) {
    const start = boundaries[index - 1], end = boundaries[index], rate = find(timing.intervals, start);

    if (!rate) continue;
    const mps = rate.sample.value!, layer = mps === 0 ? -1 : bins.findIndex(intervals => !!find(intervals, start));
    const terrain = layer < 0 ? undefined : find(bins[layer], start);

    if (mps > 0 && !terrain && activity.parseOptions?.tss?.enableHeuristicFallbacks === false) continue;
    const grade = mps === 0 || !terrain ? 0 : Math.max(-0.45, Math.min(0.45, terrain.sample.value! / (layer === 2 ? mps : 100)));
    const cost = 3.6 + grade * (19.5 + grade * (46.3 + grade * (-43.3 + grade * (-30.4 + 155.4 * grade))));
    const lastRun = runs[runs.length - 1];
    const prior = lastRun?.[lastRun.length - 1];

    if (!prior || prior.end !== start || prior.rate.run !== rate.run || layer >= 0 && prior.layer === layer && prior.terrainRun !== terrain?.run) runs.push([]);
    runs[runs.length - 1].push({ start, end, value: mps * cost / 3.6, rate, layer, terrainRun: terrain?.run });

    if (layer >= 0) used.add(layer);
  }

  for (const layer of used) stops.push(...inheritedTimerStops(layers[layer]?.sourceTiming, clock));
  let fourth = 0, count = 0, represented = 0;

  for (const run of runs) {
    const first = run[0].start, last = run[run.length - 1].end;
    let edge = first, cursor = 0;

    for (let scheduled = first + 30000; ; scheduled += 1000) {
      let end = scheduled;

      if (end > last) {
        const shortfall = end - last, period = run[run.length - 1].rate.periodMs;
        const originals = new Map(run.map(piece => [piece.rate.sample.id, piece.rate]));
        const rows = [...originals.values()], records = rows.flatMap(row => row.sample.evidence?.sourceRecordId === undefined ? [] : [row.sample.evidence.sourceRecordId]);

        if (scheduled === first + 30000 || shortfall > 5 || shortfall >= period / 2 || stops.some(stop => stop >= last && stop <= end) ||
          rows.some(row => !['recorded', 'edited'].includes(row.sample.origin) || row.sample.evidence?.timestampEdited || Math.max(row.periodMs, period) >= 1.5 * Math.min(row.periodMs, period)) ||
          new Set(records).size !== records.length || rows.length !== Math.round((end - first) / period)) break;
        end = last;
      }

      const start = end - 30000;
      let weighted = 0;

      while (cursor < run.length && run[cursor].end <= start) cursor++;

      for (let index = cursor; index < run.length && run[index].start < end; index++) {
        const piece = run[index];
        weighted += piece.value * (Math.min(end, piece.end) - Math.max(start, piece.start));
      }

      fourth += (weighted / 30000) ** 4;
      count++;
      edge = end;

      if (edge === last) break;
    }

    represented += edge - first;
  }

  const duration = resolvedScoringTiming(activity, timing.activeDurationMs).seconds;

  return count && 10 * represented >= 9 * Math.max(timing.activeDurationMs, duration * 1000) ? duration / 36 * Math.sqrt(fourth / count) / threshold ** 2 : null;
}

function removeStreamIfPresent(activity: ActivityInterface, streamType: string): void {
  if (activity.hasStreamData(streamType)) {
    activity.removeStream(streamType);
  }
}

function recomputeFixtureWithPaceTss(activity: ActivityInterface, thresholdSpeed: number): number | undefined {
  activity.parseOptions = new ActivityParsingOptions({
    tss: {
      preserveImportedTss: false,
      enableHeuristicFallbacks: false,
      overrides: {
        functionalThresholdPace: thresholdSpeed
      }
    }
  });
  removeStreamIfPresent(activity, DataPower.type);
  removeStreamIfPresent(activity, DataHeartRate.type);
  [
    DataFTP.type,
    DataPowerIntensityFactor.type,
    DataPowerNormalized.type,
    DataTrainingStressScore.type,
    DataTrainingStressScoreMethod.type
  ].forEach(statType => activity.removeStat(statType));

  ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
  return activity.getStat(DataTrainingStressScore.type)?.getValue() as number | undefined;
}

describe('Training Stress Score integration', () => {
  it.each(ActivityTypesHelper.getActivityTypesAsUniqueArray())(
    'preserves imported TSS for %s for every legacy flag setting despite calculation inputs',
    type => {
      for (const preserveImportedTss of [undefined, true, false]) {
        for (const importedMethod of [undefined, TrainingStressScoreMethod.IMPORTED]) {
          for (const importedTss of [0, 42.375]) {
            const options = new ActivityParsingOptions({
              generateUnitStreams: false,
              tss: {
                preserveImportedTss,
                overrides: { functionalThresholdPower: 200, lactateThresholdHR: 160, metScore: 6, thresholdMet: 6 }
              }
            });
            const activity = createActivity(type as ActivityTypes, 60, options);
            activity.addStat(new DataTrainingStressScore(importedTss));
            if (importedMethod !== undefined) {
              activity.addStat(new DataTrainingStressScoreMethod(importedMethod));
            }
            addNumericStream(activity, DataPower.type, new Array(60).fill(200));
            addNumericStream(activity, DataHeartRate.type, new Array(60).fill(160));
            activity.addStat(new DataEnergy(120));
            activity.addStat(new DataWeight(70));
            ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
            expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(importedTss);
            expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(
              TrainingStressScoreMethod.IMPORTED
            );

            const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));
            restored.parseOptions = options;
            ActivityUtilities.generateMissingStreamsAndStatsForActivity(restored);
            expect(restored.type).toBe(type);
            expect(restored.getStat(DataTrainingStressScore.type)?.getValue()).toBe(importedTss);
            expect(restored.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(
              TrainingStressScoreMethod.IMPORTED
            );
          }
        }
      }
    }
  );

  it('preserves imported TSS by default and sets method to IMPORTED', () => {
    const activity = createActivity(ActivityTypes.Cycling, 1200);
    activity.addStat(new DataTrainingStressScore(42.5));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(42.5);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
  });

  it.each([
    ActivityTypes.Driving,
    ActivityTypes.Wheelchair,
    ActivityTypes.WheelchairPushWalk,
    ActivityTypes.WheelchairPushRun,
    ActivityTypes.IndoorWheelchairPushWalk,
    ActivityTypes.IndoorWheelchairPushRun,
    ActivityTypes.ATV,
    ActivityTypes.Motocross,
    ActivityTypes.Rally,
    ActivityTypes.Overlanding,
    ActivityTypes.Paramotoring,
    ActivityTypes.RCDroneFlying,
    ActivityTypes.VideoGaming
  ])('does not calculate TSS for %s even when power inputs are available', activityType => {
    const activity = createActivity(
      activityType,
      1200,
      new ActivityParsingOptions({
        tss: {
          preserveImportedTss: false,
          overrides: {
            functionalThresholdPower: 250
          }
        }
      })
    );
    addNumericStream(activity, DataPower.type, new Array(1200).fill(250));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
  });

  it.each([
    ActivityTypes.Driving,
    ActivityTypes.Wheelchair,
    ActivityTypes.WheelchairPushWalk,
    ActivityTypes.WheelchairPushRun,
    ActivityTypes.IndoorWheelchairPushWalk,
    ActivityTypes.IndoorWheelchairPushRun,
    ActivityTypes.ATV,
    ActivityTypes.Motocross,
    ActivityTypes.Rally,
    ActivityTypes.Overlanding,
    ActivityTypes.Paramotoring,
    ActivityTypes.RCDroneFlying,
    ActivityTypes.VideoGaming
  ])('preserves imported TSS for %s even when imported-TSS preservation is disabled', activityType => {
    const activity = createActivity(
      activityType,
      1200,
      new ActivityParsingOptions({ tss: { preserveImportedTss: false } })
    );
    activity.addStat(new DataTrainingStressScore(42.5));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(42.5);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
  });

  it.each([
    ActivityTypes.Driving,
    ActivityTypes.Wheelchair,
    ActivityTypes.WheelchairPushWalk,
    ActivityTypes.WheelchairPushRun,
    ActivityTypes.IndoorWheelchairPushWalk,
    ActivityTypes.IndoorWheelchairPushRun,
    ActivityTypes.ATV,
    ActivityTypes.Motocross,
    ActivityTypes.Rally,
    ActivityTypes.Overlanding,
    ActivityTypes.Paramotoring,
    ActivityTypes.RCDroneFlying,
    ActivityTypes.VideoGaming
  ])('removes stale calculated TSS for unsupported activity %s', activityType => {
    const activity = createActivity(activityType, 1200);
    activity.addStat(new DataTrainingStressScore(42.5));
    activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.POWER));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
  });

  describe.each([
    ActivityTypes.ATV,
    ActivityTypes.Motocross,
    ActivityTypes.Rally,
    ActivityTypes.Overlanding,
    ActivityTypes.IndoorWheelchairPushWalk,
    ActivityTypes.IndoorWheelchairPushRun,
    ActivityTypes.Paramotoring,
    ActivityTypes.RCDroneFlying
  ])('TSS exclusion policy for %s', type => {
    it.each([TrainingStressScoreMethod.HR, TrainingStressScoreMethod.MET])(
      'suppresses %s calculation and stale scores',
      method => {
        const activity = createActivity(
          type,
          600,
          new ActivityParsingOptions({
            tss: { overrides: { lactateThresholdHR: 160, metScore: 6, thresholdMet: 6 } }
          })
        );
        if (method === TrainingStressScoreMethod.HR) {
          addNumericStream(activity, DataHeartRate.type, new Array(600).fill(160));
        }
        activity.addStat(new DataEnergy(120));
        activity.addStat(new DataWeight(70));
        ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
        expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
        expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
        activity.addStat(new DataTrainingStressScore(42.5));
        activity.addStat(new DataTrainingStressScoreMethod(method));
        ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
        expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
        expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
      }
    );

    it.each([true, false])('preserves explicitly imported scores with preserveImportedTss=%s', preserveImportedTss => {
      const activity = createActivity(type, 600, new ActivityParsingOptions({ tss: { preserveImportedTss } }));
      activity.addStat(new DataTrainingStressScore(42.5));
      activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
      const restored = EventImporterJSON.getActivityFromJSON(JSON.parse(JSON.stringify(activity.toJSON())));
      expect(restored.getStat(DataTrainingStressScore.type)?.getValue()).toBe(42.5);
      expect(restored.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
    });
  });

  it.each(['HR', 'MET'] as const)('suppresses calculated %s TSS for Video Gaming', method => {
    const activity = createActivity(
      ActivityTypes.VideoGaming,
      600,
      new ActivityParsingOptions({
        tss: { overrides: { lactateThresholdHR: 160, metScore: 6, thresholdMet: 6 } }
      })
    );
    if (method === 'HR') {
      addNumericStream(activity, DataHeartRate.type, new Array(600).fill(160));
    }
    activity.addStat(new DataEnergy(120));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
    expect(activity.getStat(DataEnergy.type)?.getValue()).toBe(120);
  });

  it.each([true, false])('retains explicitly imported Video Gaming TSS with preservation %s', preserveImportedTss => {
    const activity = createActivity(
      ActivityTypes.VideoGaming,
      600,
      new ActivityParsingOptions({ tss: { preserveImportedTss } })
    );
    activity.addStat(new DataTrainingStressScore(42.5));
    activity.addStat(new DataTrainingStressScoreMethod(TrainingStressScoreMethod.IMPORTED));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(42.5);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
  });

  it.each([TrainingStressScoreMethod.HR, TrainingStressScoreMethod.MET])(
    'removes previously calculated Video Gaming %s TSS',
    method => {
      const activity = createActivity(ActivityTypes.VideoGaming, 600);
      activity.addStat(new DataTrainingStressScore(42.5));
      activity.addStat(new DataTrainingStressScoreMethod(method));

      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

      expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
      expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
    }
  );

  it.each([
    ActivityTypes.Hockey,
    ActivityTypes.WinterSport,
    ActivityTypes.TeamSport,
    ActivityTypes.WaterSport,
    ActivityTypes.IndoorCycling,
    ActivityTypes.EMountainBiking,
    ActivityTypes.AdventureRacing,
    ActivityTypes.Paragliding,
    ActivityTypes.Generic,
    ActivityTypes.Chores,
    ActivityTypes.Mobility,
    ActivityTypes.PoolApnea
  ])('retains calculated TSS eligibility for %s', type => {
    const activity = createActivity(
      type,
      600,
      new ActivityParsingOptions({ tss: { overrides: { metScore: 6, thresholdMet: 6 } } })
    );

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeGreaterThan(0);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.MET);
  });

  it.each([
    ActivityTypes.EEnduroMTB,
    ActivityTypes.TrackCycling,
    ActivityTypes.RecumbentCycling,
    ActivityTypes.SpeedWalking,
    ActivityTypes.WhitewaterKayaking,
    ActivityTypes.WhitewaterRafting,
    ActivityTypes.WingsuitFlying,
    ActivityTypes.BrickTraining,
    ActivityTypes.HuntingWithDogs,
    ActivityTypes.IndoorRunning,
    ActivityTypes.BMX,
    ActivityTypes.IndoorSkiing,
    ActivityTypes.PoolTriathlon,
    ActivityTypes.ObstacleRacing,
    ActivityTypes.UltraRunning,
    ActivityTypes.IndoorWalking,
    ActivityTypes.EnduroMTB,
    ActivityTypes.Grinding,
    ActivityTypes.IndoorGrinding,
    ActivityTypes.SailRacing,
    ActivityTypes.Rucking,
    ActivityTypes.SailingExpedition,
    ActivityTypes.CCRDiving,
    ActivityTypes.IndoorHandCycle,
    ActivityTypes.TruckerWorkout
  ])('retains power TSS calculation for %s without adding a new formula', type => {
    const activity = createActivity(
      type,
      600,
      new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPower: 200 } } })
    );
    addNumericStream(activity, DataPower.type, new Array(600).fill(200));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeGreaterThan(0);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.POWER);
  });

  it('retains authoritative imported TSS even with the legacy preservation flag disabled', () => {
    const activity = createActivity(
      ActivityTypes.Cycling,
      3600,
      new ActivityParsingOptions({
        tss: {
          preserveImportedTss: false,
          overrides: {
            functionalThresholdPower: 250
          }
        }
      })
    );
    activity.addStat(new DataTrainingStressScore(42.5));
    addNumericStream(activity, DataPower.type, new Array(3600).fill(250));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(42.5);
  });

  it('uses POWER first when all methods could be computed', () => {
    const activity = createActivity(
      ActivityTypes.Running,
      600,
      new ActivityParsingOptions({
        tss: {
          overrides: {
            functionalThresholdPower: 200
          }
        }
      })
    );

    addNumericStream(activity, DataPower.type, new Array(600).fill(200));
    addNumericStream(activity, DataHeartRate.type, new Array(600).fill(160));
    addNumericStream(activity, DataSpeed.type, new Array(600).fill(3));
    addNumericStream(activity, DataVerticalSpeed.type, new Array(600).fill(0.1));
    addZoneFiveThreshold(activity, DataHeartRate.type, 170);
    addZoneFiveThreshold(activity, DataSpeed.type, 3);
    activity.addStat(new DataEnergy(200));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.POWER);
  });

  it('keeps POWER IF and TSS aligned to the same NP/FTP source', () => {
    const ftpOverride = 280;
    const activity = createActivity(
      ActivityTypes.Cycling,
      3600,
      new ActivityParsingOptions({
        tss: {
          overrides: {
            functionalThresholdPower: ftpOverride
          }
        }
      })
    );
    addNumericStream(activity, DataPower.type, new Array(3600).fill(300));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    const method = activity.getStat(DataTrainingStressScoreMethod.type)?.getValue();
    const normalizedPower = activity.getStat(DataPowerNormalized.type)?.getValue() as number;
    const intensityFactor = activity.getStat(DataPowerIntensityFactor.type)?.getValue() as number;
    const tss = activity.getStat(DataTrainingStressScore.type)?.getValue() as number;
    const derivedFtp = activity.getStat(DataFTP.type)?.getValue() as number;

    const expectedIf = Math.round((normalizedPower / ftpOverride) * 1000) / 1000;
    const expectedTss =
      Math.round(
        ((100 * 3600 * normalizedPower * (normalizedPower / ftpOverride)) / (ftpOverride * 3600)) * 10
      ) / 10;

    expect(method).toBe(TrainingStressScoreMethod.POWER);
    expect(derivedFtp).toBe(ftpOverride);
    expect(intensityFactor).toBeCloseTo(expectedIf, 3);
    expect(tss).toBeCloseTo(expectedTss, 1);
    expect(intensityFactor).toBeCloseTo(normalizedPower / derivedFtp, 3);
  });

  it('falls back to calibrated HR when POWER is unavailable', () => {
    const activity = createActivity(ActivityTypes.Running, 300, new ActivityParsingOptions({tss: {overrides: {maxHeartRate: 190, restingHeartRate: 55, lactateThresholdHR: 170}}}));
    addNumericStream(activity, DataHeartRate.type, new Array(300).fill(160));
    addZoneFiveThreshold(activity, DataHeartRate.type, 170);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.HR);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeGreaterThan(0);
  });

  it('uses Banister with complete calibration and threshold HR when resting HR is missing', () => {
    const banisterActivity = createActivity(
      ActivityTypes.Running,
      3600,
      new ActivityParsingOptions({
        tss: {
          overrides: {
            maxHeartRate: 190,
            restingHeartRate: 50,
            lactateThresholdHR: 170
          }
        }
      })
    );
    addNumericStream(banisterActivity, DataHeartRate.type, new Array(3600).fill(160));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(banisterActivity);

    const thresholdActivity = createActivity(
      ActivityTypes.Running,
      3600,
      new ActivityParsingOptions({
        tss: {
          overrides: {
            maxHeartRate: 190,
            lactateThresholdHR: 170
          }
        }
      })
    );
    addNumericStream(thresholdActivity, DataHeartRate.type, new Array(3600).fill(160));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(thresholdActivity);

    const banisterTss = banisterActivity.getStat(DataTrainingStressScore.type)?.getValue();
    const thresholdTss = thresholdActivity.getStat(DataTrainingStressScore.type)?.getValue();

    expect(banisterActivity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.HR);
    expect(thresholdActivity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.HR);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(thresholdActivity).hr).toMatchObject({ hrAlgorithm: 'THRESHOLD', estimated: true });
    expect(banisterTss).toBeDefined();
    expect(thresholdTss).toBeCloseTo(80 * 3599 / 3600, 1);
    expect(banisterTss).not.toBe(thresholdTss);
  });

  it('falls back to PACE for pace-enabled activities when HR is unavailable', () => {
    const activity = createActivity(ActivityTypes.Running, 300);
    addNumericStream(activity, DataSpeed.type, new Array(300).fill(3));
    addNumericStream(activity, DataVerticalSpeed.type, new Array(300).fill(0.1));
    addZoneFiveThreshold(activity, DataSpeed.type, 3.2);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeGreaterThan(0);
  });

  it('treats grade stream values as percent for PACE TSS inputs', () => {
    const runningWithPercentGrade = createActivity(ActivityTypes.Running, 1200);
    addNumericStream(runningWithPercentGrade, DataSpeed.type, new Array(1200).fill(3));
    addNumericStream(runningWithPercentGrade, DataGradeSmooth.type, new Array(1200).fill(10));
    addZoneFiveThreshold(runningWithPercentGrade, DataSpeed.type, 3);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(runningWithPercentGrade);

    const runningWithDerivedDecimalGrade = createActivity(ActivityTypes.Running, 1200);
    addNumericStream(runningWithDerivedDecimalGrade, DataSpeed.type, new Array(1200).fill(3));
    addNumericStream(runningWithDerivedDecimalGrade, DataVerticalSpeed.type, new Array(1200).fill(0.3));
    addZoneFiveThreshold(runningWithDerivedDecimalGrade, DataSpeed.type, 3);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(runningWithDerivedDecimalGrade);

    const percentMethod = runningWithPercentGrade.getStat(DataTrainingStressScoreMethod.type)?.getValue();
    const decimalMethod = runningWithDerivedDecimalGrade.getStat(DataTrainingStressScoreMethod.type)?.getValue();
    const percentTss = runningWithPercentGrade.getStat(DataTrainingStressScore.type)?.getValue() as number;
    const decimalTss = runningWithDerivedDecimalGrade.getStat(DataTrainingStressScore.type)?.getValue() as number;

    expect(percentMethod).toBe(TrainingStressScoreMethod.PACE);
    expect(decimalMethod).toBe(TrainingStressScoreMethod.PACE);
    expect(Math.abs(percentTss - decimalTss)).toBeLessThanOrEqual(0.2);
  });

  it('uses PACE for Track and Field (TSS pace-enabled)', () => {
    const activity = createActivity(ActivityTypes.TrackAndField, 300);
    addNumericStream(activity, DataSpeed.type, new Array(300).fill(3));
    addNumericStream(activity, DataVerticalSpeed.type, new Array(300).fill(0.1));
    addZoneFiveThreshold(activity, DataSpeed.type, 3.2);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
  });

  it('skips PACE for non-pace sports and falls back to MET', () => {
    const activity = createActivity(ActivityTypes.Cycling, 1200);
    addNumericStream(activity, DataSpeed.type, new Array(1200).fill(8));
    addNumericStream(activity, DataVerticalSpeed.type, new Array(1200).fill(0.2));
    addZoneFiveThreshold(activity, DataSpeed.type, 8.5);
    activity.addStat(new DataEnergy(220));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.MET);
  });

  it.each(['thresholdSwimSpeed', 'refSwimSpeed'])('uses explicit %s before MET', override => {
    const activity = createActivity(ActivityTypes.Swimming, 1800,
      new ActivityParsingOptions({ tss: { overrides: { [override]: 1.2 } } }));
    addNumericStream(activity, DataSpeed.type, new Array(1800).fill(1.05));
    activity.addStat(new DataEnergy(210));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.SWIM_PACE);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeCloseTo(33.5, 1);
  });

  it('reports missing pace inputs separately when a swim threshold is supplied without speed', () => {
    const activity = createActivity(ActivityTypes.OpenWaterSwimming, 1800,
      new ActivityParsingOptions({ tss: { overrides: { thresholdSwimSpeed: 1.2 } } }));
    const result = ActivityUtilities.evaluateTrainingStressScore(activity).automatic;
    expect(result.score).toBeNull();
    expect(result.reasons).toContain('missing-pace-inputs');
    expect(result.reasons).not.toContain('missing-swim-threshold');
  });

  it('converts swim-pace zone threshold (sec/100m) to speed for SWIM_PACE TSS', () => {
    const activity = createActivity(ActivityTypes.Swimming, 1800);
    addNumericStream(activity, DataSpeed.type, new Array(1800).fill(1));
    addZoneFiveThreshold(activity, DataSwimPace.type, 100);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.SWIM_PACE);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeCloseTo(50, 1);
  });

  it('continues SWIM_PACE fallback chain when swim-pace zone threshold is invalid', () => {
    const activity = createActivity(ActivityTypes.Swimming, 1800);
    addNumericStream(activity, DataSpeed.type, new Array(1800).fill(1));
    addZoneFiveThreshold(activity, DataSwimPace.type, 0);
    addZoneFiveThreshold(activity, DataSpeed.type, 1.25);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.SWIM_PACE);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeCloseTo(25.6, 1);
  });

  it('falls back to MET as last resort', () => {
    const activity = createActivity(ActivityTypes.Running, 1800);
    activity.addStat(new DataEnergy(320));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.MET);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBeGreaterThan(0);
  });

  it('skips pace when vertical speed is missing and heuristic fallbacks are disabled', () => {
    const activity = createActivity(
      ActivityTypes.Running,
      1200,
      new ActivityParsingOptions({
        tss: {
          enableHeuristicFallbacks: false
        }
      })
    );
    addNumericStream(activity, DataSpeed.type, new Array(1200).fill(3));
    addZoneFiveThreshold(activity, DataSpeed.type, 3.2);
    activity.addStat(new DataEnergy(220));
    activity.addStat(new DataWeight(70));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.MET);
  });

  it('keeps imported fixture TSS untouched and marks it as IMPORTED', async () => {
    const fixturePath = path.join(__dirname, '../../specs/fixtures/rides/fit/7386755164.fit');
    const buffer = fs.readFileSync(fixturePath);
    const event = await EventImporterFIT.getFromArrayBuffer(
      buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
    );
    const activity = event.getFirstActivity();

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(105.4);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(105.4);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.IMPORTED);
  });

  it.each(['2026-03-30_11-20.fit', 'laps-issue.fit'])(
    'improves POWER delta vs legacy rolling baseline for %s',
    async fixtureName => {
      const fixturePath = path.join(__dirname, '../../../samples/fit', fixtureName);
      const fixtureBuffer = fs.readFileSync(fixturePath);
      const fixtureArrayBuffer = fixtureBuffer.buffer.slice(
        fixtureBuffer.byteOffset,
        fixtureBuffer.byteOffset + fixtureBuffer.byteLength
      );

      const importedEvent = await EventImporterFIT.getFromArrayBuffer(fixtureArrayBuffer);
      const importedActivity = importedEvent.getFirstActivity();
      const reportedTss = importedActivity.getStat(DataTrainingStressScore.type)?.getValue() as number;
      expect(reportedTss).toBeGreaterThan(0);

      const recomputedEvent = await EventImporterFIT.getFromArrayBuffer(
        fixtureArrayBuffer,
        new ActivityParsingOptions({
          tss: {
            preserveImportedTss: false
          }
        }),
        fixtureName
      );
      const recomputedActivity = recomputedEvent.getFirstActivity();
      // Explicitly remove the authoritative import for this calculation-only parity test.
      recomputedActivity.removeStat(DataTrainingStressScore.type);
      recomputedActivity.removeStat(DataTrainingStressScoreMethod.type);
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(recomputedActivity);
      const method = recomputedActivity.getStat(DataTrainingStressScoreMethod.type)?.getValue();
      const computedTss = recomputedActivity.getStat(DataTrainingStressScore.type)?.getValue() as number;
      const ftp = recomputedActivity.getStat(DataFTP.type)?.getValue() as number;
      const powerSamples = recomputedActivity
        .getStreamDataByDuration(DataPower.type, true, true)
        .map(sample => ({ duration: sample.time / 1000, power: sample.value as number }));
      const baselineLegacyTssRaw = computeLegacyPowerTssFromSamples(powerSamples, ftp);
      const baselineLegacyTss = baselineLegacyTssRaw === null ? null : Math.round(baselineLegacyTssRaw * 10) / 10;
      const deltaCurrent = Math.abs(computedTss - reportedTss);
      const deltaLegacy = baselineLegacyTss === null ? Infinity : Math.abs(baselineLegacyTss - reportedTss);

      expect(method).toBe(TrainingStressScoreMethod.POWER);
      expect(deltaCurrent).toBeLessThan(deltaLegacy);
    }
  );

  it.each([
    ['Suunto flat run', '6914538454.fit', true],
    ['Coros hilly 10 km run', '6916663933.fit', false],
    ['Coros hilly half-marathon run', '6916728382.fit', false]
  ] as const)('matches an independent energy-cost and complete-window reference for %s', async (_label, fixtureName, completeTerrain) => {
    const fixtureBuffer = fs.readFileSync(path.join(__dirname, '../../specs/fixtures/runs/fit', fixtureName));
    const activity = (await EventImporterFIT.getFromArrayBuffer(fixtureBuffer.buffer.slice(
      fixtureBuffer.byteOffset, fixtureBuffer.byteOffset + fixtureBuffer.byteLength), undefined, fixtureName)).getFirstActivity();
    const samples = buildPaceTssSamplesFromActivity(activity);
    const thresholdSpeed = 3;
    const duration = activity.getTimer()!.getValue() as number;
    const current = TssCalculator.calculatePaceTss({ totalDurationWithoutPauses: duration,
      functionalThresholdPace: thresholdSpeed, samples, timerEvents: activity.getAllEvents() });
    const expected = calculateEnergyCostCorrectedPaceTss(samples, thresholdSpeed, duration, activity.getAllEvents());
    expect(activity.type).toBe(ActivityTypes.Running);
    expect(samples.length).toBeGreaterThan(30);
    expect(current).not.toBeNull();
    expect(expected).not.toBeNull();
    expect(current?.trainingStressScore).toBeCloseTo(expected as number, 8);
    const persisted = recomputeFixtureWithPaceTss(activity, thresholdSpeed);
    if (!completeTerrain) {
      // The compatibility grid is sparse even though the native intervals meet the rolling coverage gate.
      expect(samples.length).toBeLessThan(getFiniteStreamSamples(activity, DataSpeed.type).length);
    }

    const nativeExpected = calculateNativePaceReference(activity, thresholdSpeed);

    expect(nativeExpected).not.toBeNull();
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe(TrainingStressScoreMethod.PACE);
    expect(persisted).toBeCloseTo(nativeExpected!, 1);
  });

  it.each([ActivityTypes.Running, ActivityTypes.TrailRunning, ActivityTypes.Treadmill, ActivityTypes.TrackAndField])(
    'uses explicit pauses and active duration for %s pace TSS with file speed zones', type => {
      const activity = createActivity(type, 3600);
      activity.addStat(new DataTimerTime(2400));
      activity.addStat(new DataDuration(2400));
      addNumericStream(activity, DataSpeed.type, Array.from({ length: 3600 }, (_, second) =>
        second >= 1200 && second < 2400 ? 30 : 3));
      addZoneFiveThreshold(activity, DataSpeed.type, 3);
      activity.addEvent(new DataStartEvent(0));
      activity.addEvent(new DataStopEvent(1200));
      activity.addEvent(new DataStartEvent(2400));
      activity.addEvent(new DataStopAllEvent(3600));
      expect(ActivityUtilities.evaluateTrainingStressScore(activity).automatic).toMatchObject({ method: 'PACE', score: 66.7 });
      activity.addStat(new DataTrainingStressScore(0));
      expect(ActivityUtilities.evaluateTrainingStressScore(activity).automatic).toMatchObject({ method: 'IMPORTED', score: 0 });
    }
  );

  it('keeps zero pace load valid without grade and falls back from incomplete pace coverage', () => {
    const activity = createActivity(ActivityTypes.Running, 3600,
      new ActivityParsingOptions({ tss: { enableHeuristicFallbacks: false } }));
    addNumericStream(activity, DataSpeed.type, Array(3600).fill(0));
    addZoneFiveThreshold(activity, DataSpeed.type, 3);
    expect(ActivityUtilities.evaluateTrainingStressScore(activity).automatic).toMatchObject({ method: 'PACE', score: 0 });
    activity.removeStream(DataSpeed.type);
    addNumericStream(activity, DataSpeed.type, [3, ...Array(3598).fill(null), 3]);
    addNumericStream(activity, DataGrade.type, Array(3600).fill(0));
    activity.addStat(new DataEnergy(210));
    activity.addStat(new DataWeight(70));
    expect(ActivityUtilities.evaluateTrainingStressScore(activity).automatic).toMatchObject({ method: 'MET', score: 9,
      reasons: expect.arrayContaining(['calculation-unavailable']) });
  });

  it.each([60000, 60001])('uses the represented native rolling union at the exact pace coverage gate (%s ms)', duration => {
    const activity = new Activity(new Date(0), new Date(duration), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 3 } } }));

    activity.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 54000, value: 3,
      evidence: { interval: { direction: 'ending', durationMs: 54000 } } }]));
    activity.addStream(Stream.fromSamples(DataGradeSmooth.type, [{ time: 0, value: 0,
      evidence: { interval: { direction: 'starting', durationMs: 54000 } } }]));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const expected = duration === 60000 ? 1.7 : null;

    for (const result of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
      ActivityUtilities.getTrainingStressScoreEvaluations(result);
      const pace = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(result, { thresholdRunningSpeed: 3 }).runningPace;
      expect(pace).toMatchObject({ score: expected, method: expected === null ? null : 'PACE' });
      const stream = result.getStream(DataSpeed.type);

      if (!isNativeStream(stream)) throw new Error('Expected native speed evidence');
      expect(stream.getSamples()).toHaveLength(1);
    }
  });

  it.each([60000, 60001, 600000])('applies confirmed pace exclusions without reducing the coverage denominator (%s ms)', length => {
    const activity = new Activity(new Date(0), new Date(600000), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 3.5 } } }));

    const speed = Stream.fromSamples(DataSpeed.type, Array.from({ length: 600 }, (_, second) => ({
      time: second * 1000, value: second >= 200 && second < 260 ? 16 : 3.5,
      evidence: { interval: { direction: 'starting' as const, durationMs: 1000 } }
    })));

    activity.addStream(speed);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const original = speed.getSamples(), timer = activity.getStat(DataTimerTime.type)?.getValue();
    const range = length === 600000 ? { start: 0, end: length } : { start: 200000, end: 200000 + length };
    const initial = activity.getStat(DataTrainingStressScore.type)?.getValue();
    expect(initial).toBe(99.4);
    activity.setConfirmedPaceExclusions([range]);
    expect(activity.hasStaleCalculations()).toBe(true);
    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    activity.recalculate();

    for (const result of [activity, activity.clone(), EventImporterJSON.getActivityFromJSON(activity.toJSON())]) {
      ActivityUtilities.getTrainingStressScoreEvaluations(result);
      const evaluation = ActivityUtilities.evaluateTrainingStressScoreWithCalibration(result, { thresholdRunningSpeed: 3.5 }).runningPace;
      expect(evaluation?.score).toBe(length === 60000 ? 16.7 : null);

      if (length !== 60000) expect(evaluation?.reasons).toContain('calculation-unavailable');
      expect(result.getConfirmedPaceExclusions!()).toEqual([range]);
      expect(result.getStat(DataTimerTime.type)?.getValue()).toBe(timer);
      const retainedSpeed = result.getStream(DataSpeed.type);

      if (!isNativeStream(retainedSpeed)) throw new Error('Expected native speed evidence');
      expect(retainedSpeed.getSamples()).toEqual(original);
      result.editAndRecalculate!(() => result.setConfirmedPaceExclusions!([]));
      expect(ActivityUtilities.evaluateTrainingStressScoreWithCalibration(result, { thresholdRunningSpeed: 3.5 }).runningPace?.score).toBe(initial);
    }
  });

  it('preserves independent power scoring while confirming pace exclusions', () => {
    const activity = createActivity(ActivityTypes.Running, 60, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 3, functionalThresholdPower: 250 } } }));

    addNumericStream(activity, DataPower.type, Array(60).fill(200));
    addNumericStream(activity, DataSpeed.type, Array(60).fill(3));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const score = activity.getStat(DataTrainingStressScore.type), normalized = activity.getStat(DataPowerNormalized.type);

    expect(score?.getValue()).toBe(1.1);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('POWER');
    activity.setConfirmedPaceExclusions([{ start: 10000, end: 20000 }]);
    expect(activity.getStat(DataTrainingStressScore.type)).toBe(score);
    expect(activity.getStat(DataPowerNormalized.type)).toBe(normalized);
    activity.recalculate();
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(1.1);
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).runningPace).toMatchObject({ method: 'POWER', reasons: expect.arrayContaining(['calculation-unavailable']) });
  });

  it.each([false, true])('rejects changed exclusions when an actual pace input was omitted (previous exclusion=%s)', prior => {
    const options = new ActivityParsingOptions({ tss: { overrides: { functionalThresholdPace: 4 } } });
    const activity = createActivity(ActivityTypes.Running, 120, options);
    const cue = [{ start: 50000, end: 55000 }];

    for (const [type, value] of [[DataSpeed.type, 4], [DataGradeSmooth.type, 10], [DataGrade.type, 0]] as const) {
      activity.addStream(Stream.fromSamples(type, [{ time: 0, value,
        evidence: { interval: { direction: 'starting', durationMs: 120000 } } }]));
    }

    if (prior) activity.setConfirmedPaceExclusions(cue);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('PACE');

    for (const includeTypes of [[DataSpeed.type, DataGrade.type], [DataGradeSmooth.type]]) {
      const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes } }));
      const targets = [selected, selected.clone!(), EventImporterJSON.getActivityFromJSON(selected.toJSON())];

      for (const target of targets) {
        const before = target.toJSON();
        target.setConfirmedPaceExclusions!(prior ? cue : []);
        expect(target.toJSON()).toEqual(before);
        const changed = prior ? [] : cue;
        expect(() => target.setConfirmedPaceExclusions!(changed)).toThrow('Changing pace exclusions requires the original');
        expect(() => target.editAndRecalculate!(() => target.setConfirmedPaceExclusions!(changed))).toThrow('Changing pace exclusions requires the original');
        expect(target.toJSON()).toEqual(before);
      }
    }

    // Explicitly removing an actual input permits recalculation with its
    // remaining alternative, unlike silently omitting that input on selection.
    activity.editAndRecalculate(() => {
      activity.removeStream(DataGradeSmooth.type);
      activity.setConfirmedPaceExclusions(prior ? [] : cue);
    });
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(3.3);
  });

  it('unions hypothetical and confirmed pace exclusions without changing recording or calculation state', () => {
    const activity = createActivity(ActivityTypes.Running, 60);
    activity.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 3,
      evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.addStream(Stream.fromSamples(DataGrade.type, [{ time: 0, value: 10,
      evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.setConfirmedPaceExclusions([{ start: 15000, end: 20000 }]);
    const before = activity.toJSON();

    const support = runningPaceSupport(activity, undefined, activity.getAllStreams(), false,
      [{ start: 18000, end: 22250 }, { start: 10000, end: 16000 }, { start: 15000, end: 20000 }]);

    expect(support?.intervals.map(({ start, end, grade }) => ({ start, end, grade }))).toEqual([
      { start: 0, end: 10000, grade: 0.1 }, { start: 22250, end: 60000, grade: 0.1 }
    ]);
    expect(support?.timing.activeDurationMs).toBe(60000);
    expect(activity.toJSON()).toEqual(before);
  });

  it('does not use a shifted final pace window at a confirmed exclusion boundary', () => {
    const activity = new Activity(new Date(0), new Date(31000), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 1 } } }));

    activity.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: second < 30 ? 1 : 4 }))));
    activity.setConfirmedPaceExclusions([{ start: 30999, end: 31000 }]);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const wire = activity.toJSON();
    expect(wire.recording?.calculationState?.paceRollingTails).toEqual([]);
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0.9);
    expect(EventImporterJSON.getActivityFromJSON(wire).getStat(DataTrainingStressScore.type)?.getValue()).toBe(0.9);
  });

  it('keeps stationary speed support independent of structural gaps in unused grade', () => {
    const activity = new Activity(new Date(0), new Date(60000), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 3 } } }));

    activity.addStream(Stream.fromSamples(DataSpeed.type, [{ time: 0, value: 0,
      evidence: { interval: { direction: 'starting', durationMs: 60000 } } }]));
    activity.addStream(Stream.fromSamples(DataGradeSmooth.type, [0, 20000].map(time => ({ time, value: 10,
      evidence: { interval: { direction: 'starting' as const, durationMs: time === 0 ? 20000 : 40000 } } })),
      { discontinuities: [{ start: 20000, end: 20000 }] }));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('PACE');
    expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(0);
  });

  it.each([0, 1, 5, 6])('retains the actual terminal pace-window evidence through a selective reopen (%s ms)', shortfall => {
    const end = 31000 - shortfall;

    const activity = new Activity(new Date(0), new Date(end), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 1 } } }));

    activity.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: second < 30 ? 1 : 4 }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const tail = shortfall === 1 || shortfall === 5;
    const expected = tail ? [{ start: 0, end, scheduledEnd: 31000 }] : [];
    const wire = activity.toJSON();
    expect(wire.recording?.calculationState?.paceRollingTails).toEqual(expected);
    const selected = EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }));

    if (!(selected instanceof Activity)) throw new Error('Expected activity');
    const before = selected.getStat(DataTrainingStressScore.type)?.getValue();
    expect(before).toBeDefined();
    selected.editAndRecalculate(() => selected.addEvent(new DataStopEvent(end / 1000)));
    expect(selected.getStat(DataTrainingStressScore.type)?.getValue()).toBe(tail ? undefined : before);

    if (tail) {
      wire.recording!.calculationState!.paceRollingTails = [];
      expect(() => EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))).toThrow('Invalid native rolling pace evidence');
    }
  });

  it.each([0, 1, 5, 6])('retains the applied pace policy only while a generated score is pending (%s ms)', shortfall => {
    const activity = new Activity(new Date(0), new Date(31000 - shortfall), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 1 } } }));

    activity.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: second < 30 ? 1 : 4 }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const previous = activity.getStat(DataTrainingStressScore.type)?.getValue();
    const evidence = activity.toJSON().recording?.calculationState?.paceRollingTails;
    expect(previous).toBeDefined();
    expect(activity.toJSON().recording?.calculationState?.appliedPaceFallbacks).toBeUndefined();
    activity.parseOptions.tss!.enableHeuristicFallbacks = false;
    const wire = activity.toJSON();
    expect(activity.hasStaleCalculations()).toBe(true);
    expect(wire.recording?.calculationState).toMatchObject({ stale: true, appliedPaceFallbacks: true, paceRollingTails: evidence });
    expect(ActivityUtilities.getTrainingStressScoreEvaluations(activity).runningPace?.score).toBeNull();

    for (const result of [activity.clone(), EventImporterJSON.getActivityFromJSON(wire), EventImporterJSON.getActivityFromJSON(wire,
      new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))]) {
      if (!(result instanceof Activity)) throw new Error('Expected activity');
      expect(result.hasStaleCalculations()).toBe(true);
      expect(result.getStat(DataTrainingStressScore.type)?.getValue()).toBe(previous);
      expect(result.toJSON().recording?.calculationState?.appliedPaceFallbacks).toBe(true);
      result.recalculate();
      expect(result.getStat(DataTrainingStressScore.type)).toBeUndefined();
      expect(result.hasStaleCalculations()).toBe(false);
      expect(result.toJSON().recording?.calculationState?.appliedPaceFallbacks).toBeUndefined();
      expect(result.toJSON().recording?.calculationState?.paceRollingTails).toBeUndefined();
    }

    for (const result of [activity, EventImporterJSON.getActivityFromJSON(wire)]) {
      if (!(result instanceof Activity)) throw new Error('Expected activity');
      result.parseOptions.tss!.enableHeuristicFallbacks = true;
      expect(result.hasStaleCalculations()).toBe(false);
      expect(result.toJSON().recording?.calculationState?.appliedPaceFallbacks).toBeUndefined();
    }
  });

  it('validates pace tail evidence against complete input even after selection', () => {
    const end = 30999;
    const types = [DataSpeed.type, DataGrade.type, DataGradeSmooth.type, DataVerticalSpeed.type];

    const activity = new Activity(new Date(0), new Date(end), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { overrides: { functionalThresholdPace: 1 } } }));

    for (const type of types) activity.addStream(Stream.fromSamples(type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: type === DataSpeed.type ? 1 : 0 }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const selection = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: types } }));
    const wire = selection.toJSON();
    expect(wire.recording?.calculationState?.paceRollingTails).toEqual([{ start: 0, end, scheduledEnd: 31000 }]);
    wire.recording!.calculationState!.paceRollingTails = [];
    expect(() => EventImporterJSON.getActivityFromJSON(wire)).toThrow('Invalid native rolling pace evidence');
    expect(() => EventImporterJSON.getActivityFromJSON(wire, new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate'] } }))).toThrow('Invalid native rolling pace evidence');
  });

  it.each(['late speed', 'invalid speed', 'late grade'] as const)('checks retained pace tails against known speed support with %s', missing => {
    const end = 61999;

    const activity = new Activity(new Date(0), new Date(end), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 1 } } }));

    const rows = Array.from({ length: 62 }, (_, second) => ({ time: second * 1000, value: missing === 'invalid speed' && second === 2 ? null : 1 }));
    const gradeStart = missing === 'late grade' ? 3000 : 0;
    activity.addStream(Stream.fromSamples(DataSpeed.type, missing === 'late speed' ? rows.slice(3) : rows));
    activity.addStream(Stream.fromSamples(DataGradeSmooth.type, [{ time: gradeStart, value: 10,
      evidence: { interval: { direction: 'starting', durationMs: end - gradeStart } } }]));
    activity.recalculate();
    const score = activity.getStat(DataTrainingStressScore.type)?.getValue();
    expect(score).toBeDefined();
    const selected = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

    for (const pending of [false, true]) {
      if (pending) selected.endDate.setTime(end + 1000);
      const wire = selected.toJSON();
      expect(wire.recording?.calculationState).toMatchObject({ paceOmittedInputs: [DataGradeSmooth.type],
        paceRollingTails: [{ start: 3000, end, scheduledEnd: 62000 }] });

      for (const selection of [undefined, new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } })]) {
        const reopened = EventImporterJSON.getActivityFromJSON(wire, selection);
        expect(reopened.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);

        if (missing !== 'late grade') {
          const forged = selected.toJSON();
          forged.recording!.calculationState!.paceRollingTails = [{ start: 1000, end: 31999, scheduledEnd: 32000 }];
          expect(() => EventImporterJSON.getActivityFromJSON(forged, selection)).toThrow('Invalid native rolling pace evidence');
        }
      }
    }
  });

  it.each([false, true])('validates original observation counts for a partially selected pace tail (mixed=%s)', mixed => {
    const end = 61999;

    const activity = new Activity(new Date(0), new Date(end), ActivityTypes.Running, creator, new ActivityParsingOptions({
      tss: { enableHeuristicFallbacks: false, overrides: { functionalThresholdPace: 1 } } }));

    const speed = Array.from({ length: 62 }, (_, second) => ({ time: second * 1000, value: second < 32 ? 1 : 4 }));
    activity.addStream(Stream.fromSamples(DataSpeed.type, mixed ? [speed[0], { ...speed[1], evidence: { interval: { direction: 'starting', durationMs: 2000 } } }, ...speed.slice(3)] : speed));
    activity.addStream(Stream.fromSamples(DataGradeSmooth.type, [{ time: 3000, value: 10, evidence: { interval: { direction: 'starting', durationMs: end - 3000 } } }]));
    activity.setConfirmedPaceExclusions([{ start: 0, end: 500.125 }]);
    activity.recalculate();
    const partial = EventImporterJSON.getActivityFromJSON(activity.toJSON(), new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));
    const wire = partial.toJSON();
    expect(wire.recording?.calculationState?.paceRollingTails).toEqual([{ start: 3000, end, scheduledEnd: 62000 }]);

    for (const selection of [undefined, new ActivityParsingOptions({ streams: { includeTypes: ['Distance'] } })]) {
      expect(EventImporterJSON.getActivityFromJSON(wire, selection).getStat(DataTrainingStressScore.type)?.getValue()).toBe(activity.getStat(DataTrainingStressScore.type)?.getValue());
      wire.recording!.calculationState!.paceRollingTails = [{ start: 1000, end: 31999, scheduledEnd: 32000 }];

      if (mixed) expect(() => EventImporterJSON.getActivityFromJSON(wire, selection)).toThrow('Invalid native rolling pace evidence');
      else expect(EventImporterJSON.getActivityFromJSON(wire, selection).getStat(DataTrainingStressScore.type)?.getValue()).toBeDefined();
      wire.recording!.calculationState!.paceRollingTails = [{ start: 1500, end: 32499, scheduledEnd: 32500 }];
      expect(() => EventImporterJSON.getActivityFromJSON(wire, selection)).toThrow('Invalid native rolling pace evidence');
      wire.recording!.calculationState!.paceRollingTails = [{ start: 3000, end, scheduledEnd: 62000 }];
    }
  });

  it('retains the pace input scope when a selected strict recording replaces its parsing options', () => {
    const options = (enabled: boolean) => new ActivityParsingOptions({ tss: { enableHeuristicFallbacks: enabled } });
    const activity = new Activity(new Date(0), new Date(30999), ActivityTypes.Running, creator, options(false));
    addZoneFiveThreshold(activity, DataSpeed.type, 1);
    const rows = Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: second < 30 ? 1 : 4 }));
    activity.addStream(Stream.fromSamples(DataSpeed.type, rows));
    activity.addStream(Stream.fromSamples(DataGradeSmooth.type, rows.map(row => ({ ...row, value: 0 }))));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const original = activity.toJSON();
    const score = activity.getStat(DataTrainingStressScore.type)?.getValue();
    const proof = original.recording?.calculationState?.paceRollingTails;
    expect(proof).toEqual([{ start: 0, end: 30999, scheduledEnd: 31000 }]);
    expect(original.recording?.calculationState?.paceOmittedInputs).toBeUndefined();
    const selected = EventImporterJSON.getActivityFromJSON(original, new ActivityParsingOptions({ streams: { includeTypes: [DataSpeed.type] } }));

    for (const enabled of [false, true]) {
      if (!(selected instanceof Activity)) throw new Error('Expected activity');
      const copy = selected.clone();
      copy.parseOptions = options(enabled);
      const saved = copy.toJSON();
      expect(saved.recording?.calculationState?.paceOmittedInputs).toEqual([DataGradeSmooth.type]);
      const reopened = EventImporterJSON.getActivityFromJSON(saved);

      if (!(reopened instanceof Activity)) throw new Error('Expected activity');
      expect(reopened.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
      expect(reopened.toJSON().recording?.calculationState?.paceRollingTails).toEqual(proof);
      expect(reopened.hasStaleCalculations()).toBe(enabled);

      if (!enabled) {
        reopened.recalculate();
        expect(reopened.getStat(DataTrainingStressScore.type)?.getValue()).toBe(score);
      }
    }

    original.recording!.calculationState!.paceOmittedInputs = [DataGradeSmooth.type];
    expect(() => EventImporterJSON.getActivityFromJSON(original)).toThrow('Invalid native omitted pace input');
  });

  it('invalidates a generated running MET fallback when flat terrain becomes eligible', () => {
    const create = (enabled: boolean) => {
      const activity = new Activity(new Date(0), new Date(30999), ActivityTypes.Running, creator,
        new ActivityParsingOptions({ tss: { enableHeuristicFallbacks: enabled } }));

      addZoneFiveThreshold(activity, DataSpeed.type, 1);
      activity.addStat(new DataEnergy(5));
      activity.addStat(new DataWeight(70));
      activity.addStream(Stream.fromSamples(DataSpeed.type, Array.from({ length: 31 }, (_, second) => ({ time: second * 1000, value: second < 30 ? 1 : 4 }))));
      ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

      return activity;
    };

    const strict = create(false), flat = create(true);
    expect(strict.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('MET');
    expect(flat.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('PACE');

    for (const activity of [strict, strict.clone(), EventImporterJSON.getActivityFromJSON(strict.toJSON())]) {
      if (!(activity instanceof Activity)) throw new Error('Expected activity');
      activity.parseOptions.tss!.enableHeuristicFallbacks = true;
      expect(activity.hasStaleCalculations()).toBe(true);
      const saved = activity.toJSON();
      expect(saved.recording?.calculationState).toMatchObject({ stale: true, appliedPaceFallbacks: false });
      const reopened = EventImporterJSON.getActivityFromJSON(saved);

      if (!(reopened instanceof Activity)) throw new Error('Expected activity');
      expect(reopened.hasStaleCalculations()).toBe(true);
      expect(reopened.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('MET');
      reopened.parseOptions.tss!.enableHeuristicFallbacks = false;
      expect(reopened.hasStaleCalculations()).toBe(false);
      activity.recalculate();
      expect(activity.getStat(DataTrainingStressScore.type)?.getValue()).toBe(flat.getStat(DataTrainingStressScore.type)?.getValue());
      expect(activity.getStat(DataTrainingStressScoreMethod.type)?.getValue()).toBe('PACE');
      expect(activity.toJSON().recording?.calculationState?.appliedPaceFallbacks).toBeUndefined();
    }
  });

  it('keeps TSS unset when no method inputs are available', () => {
    const activity = createActivity(ActivityTypes.Cycling, 1200);

    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    expect(activity.getStat(DataTrainingStressScore.type)).toBeUndefined();
    expect(activity.getStat(DataTrainingStressScoreMethod.type)).toBeUndefined();
  });
});
