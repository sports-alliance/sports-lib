import { ActivityInterface } from '../../activities/activity.interface';
import { Activity } from '../../activities/activity';
import { ActivityTypes } from '../../activities/activity.types';
import { DataDuration } from '../../data/data.duration';
import {
  DataDurabilityEvidence,
  type DurabilityEvidenceValue,
  normalizeDurabilityEvidenceValue
} from '../../data/data.durability-evidence';
import { DataGrade } from '../../data/data.grade';
import { DataGradeAdjustedSpeed } from '../../data/data.grade-adjusted-speed';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataHeartRateZoneFiveDuration } from '../../data/data.heart-rate-zone-five-duration';
import { DataHeartRateZoneFourDuration } from '../../data/data.heart-rate-zone-four-duration';
import { DataHeartRateZoneOneDuration } from '../../data/data.heart-rate-zone-one-duration';
import { DataPower } from '../../data/data.power';
import { DataSpeed } from '../../data/data.speed';
import { Creator } from '../../creators/creator';
import { Stream } from '../../streams/stream';
import { SwimLengthInterface } from '../../swim-lengths/swim-length.interface';
import {
  analyzeActivityDurability,
  calculateActivityDurabilitySourceFingerprint,
  calculateAerobicEfficiency,
  hasActivityDurabilitySourceData
} from './activity-durability';
import { ActivityUtilities } from './activity.utilities';

function mockActivity(options: {
  type: ActivityTypes;
  durationSeconds?: number;
  streams?: Record<string, (number | null)[]>;
  stats?: Record<string, number>;
  swimLengths?: SwimLengthInterface[];
}): ActivityInterface {
  const durationSeconds = options.durationSeconds ?? 3600;
  return {
    type: options.type,
    startDate: new Date(0),
    endDate: new Date(durationSeconds * 1000),
    getDuration: () => new DataDuration(durationSeconds),
    getStreamData: (type: string) => options.streams?.[type] || [],
    getStat: (type: string) => {
      const value = options.stats?.[type];
      return value === undefined ? undefined : ({ getValue: () => value } as any);
    },
    getSwimLengths: () => options.swimLengths || []
  } as unknown as ActivityInterface;
}

function swimLength(
  index: number,
  paceSecondsPer100m: number,
  swolf: number,
  stroke = 'freestyle'
): SwimLengthInterface {
  const speed = 100 / paceSecondsPer100m;
  return {
    index,
    type: 'active',
    stroke,
    poolLength: { getValue: () => 25 } as any,
    distance: { getValue: () => 25 } as any,
    timerTime: { getValue: () => 25 / speed } as any,
    elapsedTime: { getValue: () => 25 / speed } as any,
    avgSpeed: { getValue: () => speed } as any,
    swolf
  } as unknown as SwimLengthInterface;
}

describe('activity durability', () => {
  it('does not improve pool coverage by dropping rejected active timing and preserves valid rests', () => {
    const lengths = Array.from({ length: 90 }, (_, i) => swimLength(i, 120, 40));
    const a = mockActivity({ type: ActivityTypes.Swimming, swimLengths: lengths });
    const before = analyzeActivityDurability(a).summary;
    const rest = {
      ...swimLength(91, 120, 40),
      type: 'idle',
      timingValidity: { version: 1, reason: 'exceeds-workout-envelope', timerTime: 4000000 }
    } as SwimLengthInterface;
    lengths.push(rest);
    const withRest = analyzeActivityDurability(a).summary;
    expect(withRest?.eligibility).toEqual(before?.eligibility);
    expect(withRest?.coverageRatio).toEqual(before?.coverageRatio);
    lengths[0].timingValidity = rest.timingValidity;
    expect(analyzeActivityDurability(a).summary).toMatchObject({
      coverageRatio: 0,
      eligibility: { eligible: false, reason: 'missing-output' }
    });
  });
  it('calculates aerobic efficiency defensively', () => {
    expect(calculateAerobicEfficiency(240, 150)).toBe(1.6);
    expect(calculateAerobicEfficiency(0, 150)).toBeNull();
    expect(calculateAerobicEfficiency(240, null)).toBeNull();
  });

  it('builds an eligible cycling timeline and compact early/late evidence', () => {
    const power = Array.from({ length: 3600 }, (_, index) => (index < 1800 ? 210 : 195));
    const heartRate = Array.from({ length: 3600 }, (_, index) => (index < 1800 ? 135 : 145));
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: {
          [DataPower.type]: power,
          [DataHeartRate.type]: heartRate
        }
      })
    );

    expect(result.timeline).toHaveLength(3600);
    expect(result.summary?.discipline).toBe('cycling');
    expect(result.summary?.eligibility).toMatchObject({ eligible: true, reason: 'eligible' });
    expect(result.summary?.eligibility).toMatchObject({
      comparisonSegments: 'halves',
      earlySampleCount: 1350,
      lateSampleCount: 1350
    });
    expect(result.summary?.evidence).toMatchObject({
      kind: 'aerobic-efficiency',
      outputRetentionPercent: expect.any(Number),
      heartRateDriftBpm: expect.any(Number)
    });
    expect(
      result.summary?.evidence && 'decouplingPercent' in result.summary.evidence
        ? result.summary.evidence.decouplingPercent
        : null
    ).toBeGreaterThan(0);
    expect(JSON.stringify(result.summary)).not.toContain('timeline');
  });

  it('requires coverage in both fixed time halves instead of splitting available samples by count', () => {
    const power = Array<number | null>(3600).fill(200);
    const heartRate = Array<number | null>(3600).fill(140);
    power.fill(null, 600, 1500);
    heartRate.fill(null, 600, 1500);

    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: { [DataPower.type]: power, [DataHeartRate.type]: heartRate }
      })
    );

    expect(result.summary?.coverageRatio).toBeCloseTo(2 / 3, 3);
    expect(result.summary?.eligibility).toMatchObject({
      eligible: false,
      reason: 'insufficient-halves',
      earlySampleCount: 450,
      lateSampleCount: 1350
    });
  });

  it('uses grade-adjusted speed for running and rejects hard-zone-heavy evidence', () => {
    const output = Array(3600).fill(3.5);
    const heartRate = Array(3600).fill(145);
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Running,
        streams: {
          [DataGradeAdjustedSpeed.type]: output,
          [DataHeartRate.type]: heartRate
        },
        stats: {
          [DataHeartRateZoneOneDuration.type]: 600,
          [DataHeartRateZoneFiveDuration.type]: 600
        }
      })
    );

    expect(result.summary?.outputSource).toBe('grade-adjusted-speed');
    expect(result.summary?.eligibility).toMatchObject({ eligible: false, reason: 'too-intense' });
  });

  it('treats Zone 4 as hard while allowing the exact configured boundary', () => {
    const streams = {
      [DataGradeAdjustedSpeed.type]: Array(3600).fill(3.5),
      [DataHeartRate.type]: Array(3600).fill(145)
    };
    const boundary = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Running,
        streams,
        stats: {
          [DataHeartRateZoneOneDuration.type]: 1200,
          [DataHeartRateZoneFourDuration.type]: 300
        }
      })
    );
    const overBoundary = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Running,
        streams,
        stats: {
          [DataHeartRateZoneOneDuration.type]: 1200,
          [DataHeartRateZoneFourDuration.type]: 301
        }
      })
    );

    expect(boundary.summary?.eligibility).toMatchObject({ eligible: true, reason: 'eligible' });
    expect(overBoundary.summary?.eligibility).toMatchObject({ eligible: false, reason: 'too-intense' });
  });

  it('falls back from sparse GAP to complete raw speed only when grade context is sufficiently covered', () => {
    const partialGap = Array<number | null>(3600).fill(null);
    partialGap.fill(3.5, 1000, 1100);
    const baseStreams = {
      [DataGradeAdjustedSpeed.type]: partialGap,
      [DataSpeed.type]: Array(3600).fill(3.4),
      [DataHeartRate.type]: Array(3600).fill(140)
    };
    const safe = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Running,
        streams: { ...baseStreams, [DataGrade.type]: Array(3600).fill(0) }
      })
    );
    const sparseGrades = Array<number | null>(3600).fill(null);
    sparseGrades[1000] = 0;
    const unsafe = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Running,
        streams: { ...baseStreams, [DataGrade.type]: sparseGrades }
      })
    );

    expect(safe.summary).toMatchObject({ outputSource: 'speed', eligibility: { eligible: true } });
    expect(unsafe.summary).toMatchObject({
      outputSource: 'grade-adjusted-speed',
      eligibility: { eligible: false, reason: 'unsupported-context' }
    });
  });

  it.each([
    [ActivityTypes.IndoorCycling, 'cycling', DataPower.type],
    [ActivityTypes.EMountainBiking, 'cycling', DataPower.type],
    [ActivityTypes.MountainBiking, 'cycling', DataPower.type],
    [ActivityTypes.BMX, 'cycling', DataPower.type],
    [ActivityTypes.TrackCycling, 'cycling', DataPower.type],
    [ActivityTypes.RecumbentCycling, 'cycling', DataPower.type],
    [ActivityTypes.IndoorRunning, 'running', DataSpeed.type],
    [ActivityTypes.IndoorTrackRunning, 'running', DataSpeed.type],
    [ActivityTypes.RoadRunning, 'running', DataGradeAdjustedSpeed.type],
    [ActivityTypes.RoadCycling, 'cycling', DataPower.type],
    [ActivityTypes.LesMillsRPM, 'cycling', DataPower.type],
    [ActivityTypes.LesMillsSprint, 'cycling', DataPower.type],
    [ActivityTypes.LesMillsTheTrip, 'cycling', DataPower.type],
    [ActivityTypes.TrailRunning, 'running', DataGradeAdjustedSpeed.type],
    [ActivityTypes.VerticalRunning, 'running', DataGradeAdjustedSpeed.type],
    [ActivityTypes.ObstacleRacing, 'running', DataGradeAdjustedSpeed.type],
    [ActivityTypes.UltraRunning, 'running', DataGradeAdjustedSpeed.type],
    [ActivityTypes.OpenWaterSwimming, 'open-water-swimming', DataSpeed.type]
  ])('groups %s into %s durability', (type, discipline, outputType) => {
    const result = analyzeActivityDurability(
      mockActivity({
        type: type as ActivityTypes,
        streams: {
          [outputType]: Array(3600).fill(outputType === DataPower.type ? 200 : 3),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      })
    );
    expect(result.summary).toMatchObject({ discipline, eligibility: { eligible: true } });
  });

  it.each([ActivityTypes['Enduro MTB'], ActivityTypes.EEnduroMTB, ActivityTypes.DownhillCycling])(
    'keeps gravity MTB type %s as explicit unsupported durability evidence',
    type => {
      const result = analyzeActivityDurability(
        mockActivity({
          type,
          streams: {
            [DataPower.type]: Array(3600).fill(200),
            [DataHeartRate.type]: Array(3600).fill(140)
          }
        })
      );

      expect(result.timeline).toEqual([]);
      expect(result.summary).toMatchObject({
        protocolVersion: 1,
        discipline: 'cycling',
        outputSource: 'power',
        outputUnit: 'W',
        qualifyingDurationSeconds: 0,
        coverageRatio: 0,
        eligibility: {
          eligible: false,
          reason: 'unsupported-context',
          validSampleCount: 0,
          earlySampleCount: 0,
          lateSampleCount: 0
        },
        evidence: null
      });
    }
  );

  it.each([ActivityTypes.DownhillCycling, ActivityTypes.EEnduroMTB])(
    'treats %s gravity MTB policy inputs as sufficient to replace stale evidence without retained streams',
    type => {
      const downhillWithoutStreams = mockActivity({ type });
      const downhillWithStreams = mockActivity({
        type,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      });

      expect(hasActivityDurabilitySourceData(downhillWithoutStreams)).toBe(true);
      expect(calculateActivityDurabilitySourceFingerprint(downhillWithoutStreams)).toBe(
        calculateActivityDurabilitySourceFingerprint(downhillWithStreams)
      );
    }
  );

  it.each([
    ActivityTypes.RacketSport,
    ActivityTypes.ParaSport,
    ActivityTypes.UltimateDisc,
    ActivityTypes.Hockey,
    ActivityTypes.WinterSport,
    ActivityTypes.TeamSport,
    ActivityTypes.WaterSport,
    ActivityTypes.Paramotoring,
    ActivityTypes.RCDroneFlying,
    ActivityTypes.AdventureRacing,
    ActivityTypes.Paragliding,
    ActivityTypes.SpeedWalking,
    ActivityTypes.WhitewaterKayaking,
    ActivityTypes.WhitewaterRafting,
    ActivityTypes.WingsuitFlying,
    ActivityTypes.BrickTraining,
    ActivityTypes.HuntingWithDogs,
    ActivityTypes.IndoorSkiing,
    ActivityTypes.ATV,
    ActivityTypes.Motocross,
    ActivityTypes.PoolTriathlon,
    ActivityTypes.IndoorWalking,
    ActivityTypes.Rally,
    ActivityTypes.WeightTraining,
    ActivityTypes.DiscGolf,
    ActivityTypes.Lacrosse,
    ActivityTypes.WaterTubing,
    ActivityTypes.Wakesurfing,
    ActivityTypes.Archery,
    ActivityTypes.MixedMartialArts,
    ActivityTypes.Dancing,
    ActivityTypes.JumpRope,
    ActivityTypes.Pickleball,
    ActivityTypes.PlatformTennis,
    ActivityTypes.Shooting,
    ActivityTypes.Geocaching,
    ActivityTypes.PoolApnea,
    ActivityTypes.Mobility,
    ActivityTypes.VideoGaming,
    ActivityTypes.Grinding,
    ActivityTypes.IndoorGrinding,
    ActivityTypes.SailRacing,
    ActivityTypes.Overlanding,
    ActivityTypes.TruckerWorkout,
    ActivityTypes.IndoorWheelchairPushWalk,
    ActivityTypes.IndoorWheelchairPushRun,
    ActivityTypes.Rucking,
    ActivityTypes.SailingExpedition,
    ActivityTypes.CCRDiving,
    ActivityTypes.Driving,
    ActivityTypes.Wheelchair,
    ActivityTypes.WheelchairPushWalk,
    ActivityTypes.WheelchairPushRun
  ])('keeps %s out of the persisted durability metric', type => {
    const result = analyzeActivityDurability(
      mockActivity({
        type,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(130)
        }
      })
    );
    expect(result).toEqual({ timeline: [], summary: null });
  });

  it.each([ActivityTypes.IndoorHandCycle, ActivityTypes.Handcycle, ActivityTypes.IndoorCycling])(
    'uses the existing cycling durability protocol for %s',
    type => {
      const activity = mockActivity({
        type,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(130)
        }
      });
      const result = analyzeActivityDurability(activity);
      expect(result.summary?.discipline).toBe('cycling');
      expect(result.summary?.outputSource).toBe('power');
      expect(result.summary?.eligibility).toMatchObject({ eligible: true, reason: 'eligible' });
      expect(result.timeline).toHaveLength(3600);
      const withoutHeartRate = mockActivity({ type, streams: { [DataPower.type]: Array(3600).fill(200) } });
      expect(analyzeActivityDurability(withoutHeartRate).summary?.eligibility.eligible).toBe(false);
    }
  );

  it('compares like-for-like active pool lengths', () => {
    const lengths = Array.from({ length: 72 }, (_, index) =>
      swimLength(index, index < 24 ? 100 : index >= 48 ? 110 : 105, index < 24 ? 35 : index >= 48 ? 39 : 37)
    );
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Swimming,
        durationSeconds: 2700,
        streams: { [DataSpeed.type]: [] },
        swimLengths: lengths
      })
    );

    expect(result.timeline).toEqual([]);
    expect(result.summary?.eligibility).toMatchObject({ eligible: true, reason: 'eligible' });
    expect(result.summary?.evidence).toMatchObject({
      kind: 'pool-consistency',
      poolLengthMeters: 25,
      stroke: 'freestyle',
      comparableLengthCount: 72,
      paceRetentionPercent: 90.909,
      swolfChange: 4
    });
    expect(result.summary?.eligibility).toMatchObject({
      comparisonSegments: 'outer-thirds',
      earlySampleCount: 24,
      lateSampleCount: 24
    });
  });

  it('keeps short, mixed-context, low-coverage, and hard pool sessions explicit', () => {
    const short = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Swimming,
        durationSeconds: 2700,
        swimLengths: Array.from({ length: 24 }, (_, index) => swimLength(index, 100, 35))
      })
    );
    const mixed = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Swimming,
        durationSeconds: 2700,
        swimLengths: Array.from({ length: 72 }, (_, index) => swimLength(index, 100, 35, 'mixed'))
      })
    );
    const valid = Array.from({ length: 72 }, (_, index) => swimLength(index, 100, 0));
    const missingContextRows = Array.from(
      { length: 72 },
      (_, index) =>
        ({
          ...swimLength(index + 72, 100, 0),
          poolLength: { getValue: () => null },
          distance: { getValue: () => null }
        }) as unknown as SwimLengthInterface
    );
    const lowCoverage = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Swimming,
        durationSeconds: 3600,
        swimLengths: [...valid, ...missingContextRows]
      })
    );
    const hard = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Swimming,
        durationSeconds: 2700,
        swimLengths: valid,
        stats: {
          [DataHeartRateZoneOneDuration.type]: 1000,
          [DataHeartRateZoneFourDuration.type]: 500
        }
      })
    );

    expect(short.summary?.eligibility.reason).toBe('insufficient-coverage');
    expect(mixed.summary?.eligibility.reason).toBe('unsupported-context');
    expect(lowCoverage.summary).toMatchObject({
      coverageRatio: 0.5,
      eligibility: { reason: 'insufficient-coverage' }
    });
    expect(hard.summary?.eligibility.reason).toBe('too-intense');
    expect(
      (
        analyzeActivityDurability(
          mockActivity({
            type: ActivityTypes.Swimming,
            durationSeconds: 2700,
            swimLengths: valid
          })
        ).summary?.evidence as any
      )?.swolfChange
    ).toBeNull();
  });

  it('supports a summary-only path without allocating a display timeline', () => {
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      }),
      { includeTimeline: false }
    );
    expect(result.timeline).toEqual([]);
    expect(result.summary?.eligibility.eligible).toBe(true);
  });

  it('canonicalizes compact evidence and strips unknown timeline fields', () => {
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      }),
      { includeTimeline: false }
    );
    const stat = new DataDurabilityEvidence({ ...result.summary, timeline: [{ output: 999 }] });
    expect(JSON.stringify(stat.toJSON())).not.toContain('timeline');
    stat.setValue({ ...stat.getDurabilityValue(), timeline: [{ output: 999 }] } as DurabilityEvidenceValue);
    expect(JSON.stringify(stat.toJSON())).not.toContain('timeline');
  });

  it('round-trips analyzer output while rejecting impossible eligible and inconsistent arithmetic', () => {
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      }),
      { includeTimeline: false }
    );
    const summary = result.summary!;
    expect(normalizeDurabilityEvidenceValue(summary)).toEqual(summary);
    expect(
      normalizeDurabilityEvidenceValue({
        ...summary,
        qualifyingDurationSeconds: 0,
        coverageRatio: 0,
        eligibility: {
          ...summary.eligibility,
          validSampleCount: 0,
          earlySampleCount: 0,
          lateSampleCount: 0
        }
      })
    ).toBeNull();
    expect(
      normalizeDurabilityEvidenceValue({
        ...summary,
        evidence:
          summary.evidence?.kind === 'aerobic-efficiency'
            ? { ...summary.evidence, outputRetentionPercent: summary.evidence.outputRetentionPercent + 1 }
            : summary.evidence
      })
    ).toBeNull();
  });

  it('keeps low-speed aerobic evidence canonical after compact rounding', () => {
    const result = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.OpenWaterSwimming,
        streams: {
          [DataSpeed.type]: Array.from({ length: 3600 }, (_, index) =>
            index < 1800 ? 0.7841418666152612 : 0.7315227118907159
          ),
          [DataHeartRate.type]: Array.from({ length: 3600 }, (_, index) =>
            index < 1800 ? 126.27571303159694 : 129.2996705923337
          )
        }
      }),
      { includeTimeline: false }
    );

    expect(result.summary).toMatchObject({
      discipline: 'open-water-swimming',
      eligibility: { eligible: true, reason: 'eligible' }
    });
    expect(normalizeDurabilityEvidenceValue(result.summary)).toEqual(result.summary);
    expect(() => new DataDurabilityEvidence(result.summary)).not.toThrow();
  });

  it('fingerprints protocol inputs deterministically and changes when source evidence changes', () => {
    const streams = {
      [DataPower.type]: Array(3600).fill(200),
      [DataHeartRate.type]: Array(3600).fill(140)
    };
    const stats = { [DataHeartRateZoneOneDuration.type]: 1800 };
    const activity = mockActivity({ type: ActivityTypes.Cycling, streams, stats });
    const original = calculateActivityDurabilitySourceFingerprint(activity);

    expect(calculateActivityDurabilitySourceFingerprint(activity)).toBe(original);
    streams[DataPower.type][1800] = 201;
    expect(calculateActivityDurabilitySourceFingerprint(activity)).not.toBe(original);
    const changedStream = calculateActivityDurabilitySourceFingerprint(activity);
    stats[DataHeartRateZoneOneDuration.type] = 1799;
    expect(calculateActivityDurabilitySourceFingerprint(activity)).not.toBe(changedStream);

    const lengths = Array.from({ length: 24 }, (_, index) => swimLength(index, 100, 35));
    const pool = mockActivity({ type: ActivityTypes.Swimming, swimLengths: lengths });
    const originalPool = calculateActivityDurabilitySourceFingerprint(pool);
    lengths[0].swolf = 36;
    expect(calculateActivityDurabilitySourceFingerprint(pool)).not.toBe(originalPool);
  });

  it('preserves the protocol-v1 fingerprint for all supported numeric edge values', () => {
    const activity = mockActivity({
      type: ActivityTypes.Cycling,
      durationSeconds: 8,
      streams: {
        [DataPower.type]: [null, NaN, Infinity, -Infinity, -0, 0, 123.456789, 200],
        [DataHeartRate.type]: [100, null, 101.5, 0, -0, NaN, Infinity, -Infinity]
      },
      stats: { [DataHeartRateZoneOneDuration.type]: 123 }
    });

    expect(calculateActivityDurabilitySourceFingerprint(activity)).toBe('durability-v1:e7472eb7e027f402');
  });

  it('preserves protocol-v1 sparse stream fingerprint behavior', () => {
    const sparsePower = new Array<number | null>(6);
    sparsePower[1] = 120;
    sparsePower[4] = 250;
    const activity = mockActivity({
      type: ActivityTypes.Cycling,
      durationSeconds: 6,
      streams: {
        [DataPower.type]: sparsePower,
        [DataHeartRate.type]: []
      }
    });

    expect(calculateActivityDurabilitySourceFingerprint(activity)).toBe('durability-v1:2b17188ff73f3967');
  });

  it('preserves protocol-v1 fingerprints across multiple hash batching boundaries', () => {
    const power = Array.from({ length: 4096 }, (_value, index) => (index % 17 === 0 ? null : index * 0.25));
    const sparseHeartRate = new Array<number | null>(4096);
    for (let index = 0; index < sparseHeartRate.length; index++) {
      if (index % 3 !== 0) {
        sparseHeartRate[index] = 90 + (index % 120);
      }
    }
    const activity = mockActivity({
      type: ActivityTypes.Cycling,
      durationSeconds: 4096,
      streams: {
        [DataPower.type]: power,
        [DataHeartRate.type]: sparseHeartRate
      }
    });

    expect(calculateActivityDurabilitySourceFingerprint(activity)).toBe('durability-v1:f7dd61d7aada0dc3');
  });

  it('reuses current evidence, regenerates stale evidence, and preserves compact summary-only data', () => {
    const start = new Date(0);
    const activity = new Activity(start, new Date(3600 * 1000), ActivityTypes.Cycling, new Creator('Test'));
    activity.addStream(activity.createStream(DataPower.type).setData(Array(3600).fill(200)));
    activity.addStream(activity.createStream(DataHeartRate.type).setData(Array(3600).fill(140)));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const original = activity.getStat(DataDurabilityEvidence.type);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(activity.getStat(DataDurabilityEvidence.type)).toBe(original);

    activity.replaceStreamData(DataPower.type, Array(3600).fill(205));
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    const regenerated = activity.getStat<DurabilityEvidenceValue>(DataDurabilityEvidence.type);
    expect(regenerated).not.toBe(original);
    expect(regenerated?.getValue().sourceFingerprint).toMatch(/^durability-v1:[0-9a-f]{16}$/);

    const compactSummary = regenerated!.getValue();
    const summaryOnly = new Activity(start, new Date(3600 * 1000), ActivityTypes.Cycling, new Creator('Test'));
    const compactStat = new DataDurabilityEvidence(compactSummary);
    summaryOnly.addStat(compactStat);
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(summaryOnly);
    expect(summaryOnly.getStat(DataDurabilityEvidence.type)).toBe(compactStat);
    expect(JSON.stringify(compactStat.toJSON())).not.toContain('timeline');
  });

  it('replaces stale summary-only gravity MTB evidence with the current unsupported-context policy', () => {
    const start = new Date(0);
    const staleEligibleSummary = analyzeActivityDurability(
      mockActivity({
        type: ActivityTypes.Cycling,
        streams: {
          [DataPower.type]: Array(3600).fill(200),
          [DataHeartRate.type]: Array(3600).fill(140)
        }
      }),
      { includeTimeline: false }
    ).summary!;
    const activity = new Activity(start, new Date(3600 * 1000), ActivityTypes.DownhillCycling, new Creator('Test'));
    const staleStat = new DataDurabilityEvidence(staleEligibleSummary);
    activity.addStat(staleStat);

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    const replacement = activity.getStat<DurabilityEvidenceValue>(DataDurabilityEvidence.type);
    expect(replacement).not.toBe(staleStat);
    expect(replacement?.getValue()).toMatchObject({
      protocolVersion: 1,
      discipline: 'cycling',
      outputSource: 'power',
      eligibility: { eligible: false, reason: 'unsupported-context' },
      evidence: null
    });
    expect(replacement?.getValue().sourceFingerprint).not.toBe(staleEligibleSummary.sourceFingerprint);
  });

  it('persists only the compact activity stat and does not promote it to an event summary', () => {
    const start = new Date(0);
    const activity = new Activity(start, new Date(3600 * 1000), ActivityTypes.Cycling, new Creator('Test'));
    activity.addStream(activity.createStream(DataPower.type).setData(Array(3600).fill(200)));
    activity.addStream(activity.createStream(DataHeartRate.type).setData(Array(3600).fill(140)));

    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);

    const stat = activity.getStat(DataDurabilityEvidence.type) as unknown as DataDurabilityEvidence;
    expect(stat).toBeDefined();
    expect(stat.getDurabilityValue().protocolVersion).toBe(1);
    expect(JSON.stringify(stat.toJSON())).not.toContain('timeline');
    expect(
      ActivityUtilities.getSummaryStatsForActivities([activity]).some(
        summary => summary.getType() === DataDurabilityEvidence.type
      )
    ).toBe(false);

    const originalValue = stat.getDurabilityValue();
    (stat as any).value = { ...originalValue, timeline: [{ output: 999 }] };
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect(JSON.stringify(activity.getStat(DataDurabilityEvidence.type)?.toJSON())).not.toContain('timeline');

    const canonicalStat = activity.getStat(DataDurabilityEvidence.type) as any;
    canonicalStat.value = { ...canonicalStat.getValue(), protocolVersion: 0 };
    ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    expect((activity.getStat(DataDurabilityEvidence.type)?.getValue() as any).protocolVersion).toBe(1);
  });
});


it('keeps native closing adjustment displays outside durability eligibility and its source fingerprint', () => {
  const length = 3600, leg = new Activity(new Date(0), new Date(length * 1000), ActivityTypes.Running, new Creator('Test'));
  leg.addStat(new DataDuration(length));
  leg.addStream(new Stream(DataHeartRate.type, Array(length + 1).fill(130)));
  const rows = Array.from({ length }, (_, index) => ({ time: index * 1000, value: 3, origin: 'calculated' as const })).filter(row => row.time !== 1200000);
  const adjusted = Stream.fromImportedSamples(DataGradeAdjustedSpeed.type, rows, { activityBounds: { start: 0, end: length * 1000 } }, length + 1);
  leg.addStream(adjusted);
  const before = analyzeActivityDurability(leg).summary, fingerprint = calculateActivityDurabilitySourceFingerprint(leg);

  adjusted.setClosingDisplayPoints([{ time: 1200000, value: 9 }]);
  expect(adjusted.getData()[1200]).toBe(9);
  expect(analyzeActivityDurability(leg).summary).toEqual(before);
  expect(calculateActivityDurabilitySourceFingerprint(leg)).toBe(fingerprint);

  ActivityUtilities.shapeStream(DataGradeAdjustedSpeed.type, leg, values => values.map(value => value * 4 / 3));
  expect(adjusted.getData()[1200]).toBe(9);
  const transformed = analyzeActivityDurability(leg).summary;
  expect(transformed?.qualifyingDurationSeconds).toBe(before?.qualifyingDurationSeconds);
  expect(transformed?.evidence).toMatchObject({ firstHalfOutput: 4, secondHalfOutput: 4 });
  expect(calculateActivityDurabilitySourceFingerprint(leg)).not.toBe(fingerprint);
});


it('uses a supplied native adjusted-speed shape transform in durability', () => {
  const length = 3600, leg = new Activity(new Date(0), new Date(length * 1000), ActivityTypes.Running, new Creator('Test'));
  leg.addStat(new DataDuration(length));
  leg.addStream(new Stream(DataHeartRate.type, Array(length).fill(130)));
  const adjusted = Stream.fromSamples(DataGradeAdjustedSpeed.type, Array.from({ length }, (_, index) => ({ time: index * 1000, value: 3 })));
  leg.addStream(adjusted);
  const before = analyzeActivityDurability(leg).summary;
  ActivityUtilities.shapeStream(DataGradeAdjustedSpeed.type, leg, values => values.map(value => value * 4 / 3));
  const after = analyzeActivityDurability(leg).summary;
  expect(after?.evidence).toMatchObject({ firstHalfOutput: 4, secondHalfOutput: 4 });
  expect(after?.sourceFingerprint).not.toBe(before?.sourceFingerprint);
  expect(after?.qualifyingDurationSeconds).toBe(before?.qualifyingDurationSeconds);
  expect(adjusted.getSamples().every(row => row.value === 3)).toBe(true);
});
