import { validGeographicSmoothing } from './geographic-policy';

/** Experimental geographic path-excess fitting; raw is the default for new recordings. */
export type GeographicSmoothing = 'raw' | 0.05 | 0.1;

export interface ActivityParsingStreamOptions {
  smooth?: {
    altitudeSmooth?: boolean;
    grade?: boolean;
    gradeSmooth?: boolean;
    /** Opt in to experimental native geographic smoothing, or explicitly select raw geometry. */
    geographicSmoothing?: GeographicSmoothing;
  };
  fixAbnormal?: { speed?: boolean };
  /**
   * Optional allowlist of stream types to include in final activity output.
   *
   * Enforced for FIT/TCX/GPX and Suunto JSON/SML importers.
   */
  includeTypes?: string[];
}

/** Controls sport detection for TCX imports. */
export interface ActivityParsingTCXOptions {
  /**
   * Infer Indoor Running, Indoor Cycling or Indoor Rowing when an activity has no
   * trackpoint Position. Defaults to true. Set to false to keep the resolved sport
   * when coordinates may have been omitted or redacted.
   */
  inferIndoorWithoutPosition?: boolean;
}

export interface ActivityParsingTssOverridesOptions {
  /** Independent FTP in watts. Same-activity FTP estimates never supply power TSS. */
  functionalThresholdPower?: number;
  functionalThresholdPace?: number;
  lactateThresholdHR?: number;
  maxHeartRate?: number;
  restingHeartRate?: number;
  refSwimSpeed?: number;
  thresholdSwimSpeed?: number;
  metScore?: number;
  thresholdMet?: number;
}

export interface ActivityParsingTssOptions {
  overrides?: ActivityParsingTssOverridesOptions;
  /** @deprecated Valid imported scores are always preserved. Remove the imported stat explicitly to recalculate it. */
  preserveImportedTss?: boolean;
  /** Allows running grade fallbacks. Never infers a swimming threshold from workout speed. */
  enableHeuristicFallbacks?: boolean;
}

export interface ActivityParsingOptionsInput {
  streams?: ActivityParsingStreamOptions;
  tcx?: ActivityParsingTCXOptions;
  tss?: ActivityParsingTssOptions;
  maxActivityDurationDays?: number;
  generateUnitStreams?: boolean;
  deviceInfoMode?: 'raw' | 'changes';
}

export class ActivityParsingOptions {
  public static readonly DEFAULT = new ActivityParsingOptions();

  /**
   * Enable/Disable streams calculations
   */
  public streams: {
    smooth: NonNullable<ActivityParsingStreamOptions['smooth']>;
    fixAbnormal: { speed?: boolean };
    includeTypes?: string[];
  };
  public tcx?: Required<ActivityParsingTCXOptions>;
  public tss?: {
    overrides: ActivityParsingTssOverridesOptions;
    preserveImportedTss: boolean;
    enableHeuristicFallbacks: boolean;
  };

  public maxActivityDurationDays: number;
  public generateUnitStreams: boolean;
  /**
   * Controls how FIT `device_info` records are exposed on `activity.creator.devices`.
   *
   * Some FIT files emit the same device identity every second with only `timestamp` changing,
   * which can generate very large payloads.
   *
   * - `raw`: Keep all parsed `device_info` rows (backwards-compatible default).
   * - `changes`: Keep the first and last row of each unchanged run per device index, even when other devices are
   *   interleaved. Identity and state changes start new runs; retained rows keep their original order. An untimestamped
   *   row explicitly marked as the creator or local device is retained as activity-wide identity data.
   *
   * `summary` is intentionally not exposed for now to avoid changing payload semantics beyond
   * run-compaction and to keep this release backwards-safe.
   */
  public deviceInfoMode: 'raw' | 'changes';

  constructor(options: ActivityParsingOptionsInput = {}) {
    this.streams = {
      smooth: {
        altitudeSmooth: options.streams?.smooth?.altitudeSmooth ?? true,
        grade: options.streams?.smooth?.grade ?? true,
        gradeSmooth: options.streams?.smooth?.gradeSmooth ?? true
      },
      fixAbnormal: {
        speed: options.streams?.fixAbnormal?.speed ?? false
      }
    };
    const geographic = options.streams?.smooth?.geographicSmoothing;

    if (geographic !== undefined) {
      if (!validGeographicSmoothing(geographic)) throw new RangeError('Invalid geographic smoothing policy');
      this.streams.smooth.geographicSmoothing = geographic;
    }

    if (options.streams?.includeTypes) {
      this.streams.includeTypes = [...options.streams.includeTypes];
    }

    this.tcx = {
      inferIndoorWithoutPosition: options.tcx?.inferIndoorWithoutPosition ?? true
    };

    this.tss = {
      overrides: {
        functionalThresholdPower: options.tss?.overrides?.functionalThresholdPower,
        functionalThresholdPace: options.tss?.overrides?.functionalThresholdPace,
        lactateThresholdHR: options.tss?.overrides?.lactateThresholdHR,
        maxHeartRate: options.tss?.overrides?.maxHeartRate,
        restingHeartRate: options.tss?.overrides?.restingHeartRate,
        refSwimSpeed: options.tss?.overrides?.refSwimSpeed,
        thresholdSwimSpeed: options.tss?.overrides?.thresholdSwimSpeed,
        metScore: options.tss?.overrides?.metScore,
        thresholdMet: options.tss?.overrides?.thresholdMet
      },
      preserveImportedTss: options.tss?.preserveImportedTss ?? true,
      enableHeuristicFallbacks: options.tss?.enableHeuristicFallbacks ?? true
    };

    this.maxActivityDurationDays = options.maxActivityDurationDays ?? 14;
    this.generateUnitStreams = options.generateUnitStreams ?? true;
    this.deviceInfoMode = options.deviceInfoMode ?? 'raw';
  }
}
