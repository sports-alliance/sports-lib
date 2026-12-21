/** Selected public calculation helpers share a module boundary without exposing
 * importer-owned calculation state or internal derivation methods. */
export { normalizeActivityMetricSemanticsForStats } from '../../activities/activity.metric-semantics';

export { analyzeActivityRR } from './activity-rr';

export { RRHeartRateFilter, filterRRHeartRate } from './rr-heart-rate';

export type { RRHeartRateSample } from './rr-heart-rate';

export { supportsRunningPaceTrainingStressScore } from './tss/tss-eligibility';

export { isValidTrainingStressScoreHrCalibration } from './tss/tss-evaluation';

export type {
  TrainingStressScorePreference,
  TrainingStressScoreHrAlgorithm,
  TrainingStressScoreCalibration,
  TrainingStressScoreReason,
  TrainingStressScoreEvaluation,
  TrainingStressScoreEvaluations
} from './tss/tss-evaluation';
