import type { ActivityInterface } from '../../activities/activity.interface';
import type { ImportedHeartRateBoundary } from '../../activities/activity-calculation-state';
import type { SampleValidity } from '../../streams/native-stream';
import { DataAltitude } from '../../data/data.altitude';
import { DataCadence } from '../../data/data.cadence';
import { DataStrokeRate } from '../../data/data.stroke-rate';
import { DataHeartRate } from '../../data/data.heart-rate';
import { DataIBI } from '../../data/data.ibi';
import { Stream } from '../../streams/stream';
import { isInternalStream, isRawIBI } from '../../streams/stream-views';
import { importedSourceEvidence, retainImportedNativeSamples } from './imported-source-evidence';
import { replaceImportedHeartRateFillTimes } from './imported-sensor-fill-times';
import { deriveSuuntoHeartRate } from './rr-heart-rate';

export function suuntoBoundaryDisplay(stream: Stream, type: string, index: number, eligible: boolean, reading?: { value: number | null; validity: SampleValidity }): void {
  const fill = type === DataAltitude.type || type === DataHeartRate.type || type === DataCadence.type || type === DataStrokeRate.type;
  const value = reading?.validity === 'valid' || type === DataHeartRate.type && reading?.value === 0 ? reading.value : null;

  if (reading && (!fill || value !== null || !eligible)) {
    stream.setBoundaryDisplay(index, value);

    return;
  }

  if (!fill || !eligible) return;
  const source = stream.getUnfilledCompatibilityData();

  for (let position = Math.min(index, source.length - 1); position >= 0; position--) {
    if (Number.isFinite(source[position])) {
      stream.setBoundaryDisplay(index, source[position]);

      return;
    }
  }
}


/** Reuse the importer's existing causal filter and source-selection threshold. */
export function refreshSuuntoHeartRate(activity: ActivityInterface, boundary: ImportedHeartRateBoundary): void {
  const heart = activity.getAllStreams().find(stream => stream.type === DataHeartRate.type);
  const beats = activity.getAllStreams().find(stream => stream.type === DataIBI.type);
  const detached = !beats ? importedSourceEvidence(activity, DataIBI.type) : undefined;
  const source = beats && isInternalStream(beats) ? beats.getNativeTimingEvidence() : detached?.timing;
  const bounds = source?.activityBounds ?? { start: 0, end: +activity.endDate - +activity.startDate };
  const samples = beats && isRawIBI(beats) && isInternalStream(beats) ? beats.getSamples() : detached?.samples ?? [];

  const derived = deriveSuuntoHeartRate(bounds.end - bounds.start, samples.map(sample => sample.validity === 'valid' ? sample.value ?? NaN : NaN),
    samples.map(sample => sample.time - bounds.start), bounds.start);

  const length = Math.ceil((+activity.endDate - +activity.startDate) / 1000) + 1;
  const projectionEnd = +activity.endDate - +activity.startDate + 1;

  let selected = heart && isInternalStream(heart) ? heart : undefined;

  if (derived.length) {
    if (selected) {
      const recorded = selected.getSamples();

      if (recorded.length) retainImportedNativeSamples(activity, DataHeartRate.type, recorded, selected.getNativeTimingEvidence());
      activity.removeStream(selected);
    }

    selected = Stream.fromImportedSamples(DataHeartRate.type, derived, { sourceId: 'suunto:RR:heart-rate', discontinuities: source?.discontinuities, activityBounds: source?.activityBounds }, length, undefined, undefined, projectionEnd);

    if (boundary.index >= 0) suuntoBoundaryDisplay(selected, DataHeartRate.type, boundary.index, boundary.independentEligible);
    activity.addStream(selected);
  } else if (!selected) {
    const prior = importedSourceEvidence(activity, DataHeartRate.type);
    const recorded = prior?.samples.some(sample => sample.validity === 'valid' || sample.value === 0) ? prior.samples : [];
    const closingAvailable = boundary.closing?.validity === 'valid' || boundary.closing?.value === 0;

    if (recorded.length || closingAvailable) {
      selected = Stream.fromImportedSamples(DataHeartRate.type, recorded, prior?.timing ?? { sourceId: 'suunto:HR', discontinuities: source?.discontinuities }, length, undefined, undefined, projectionEnd);

      if (recorded.some(sample => sample.value === 0)) selected.applyHeartRateZeroProjection();

      if (boundary.index >= 0) suuntoBoundaryDisplay(selected, DataHeartRate.type, boundary.index, boundary.independentEligible || closingAvailable, boundary.closing);
      activity.addStream(selected);
    }
  }

  const times = selected?.getSamples().filter(sample => sample.validity === 'valid' || sample.value === 0)
    .map(sample => new Date(+activity.startDate + sample.time)) ?? [];

  replaceImportedHeartRateFillTimes(activity, times);
}
