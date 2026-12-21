import { DataHeartRate } from '../../../data/data.heart-rate';
import type { SampleEvidence } from '../../../streams/native-stream';

export interface XMLObservation {
  value: number | null;
  validity: 'valid' | 'invalid' | 'missing';
  sourceId: string;
  ordinal?: number;
}

export interface XMLPointTime {
  timestamp: number;
  fraction: number;
  precisionMs?: number;
}

/** Compare precise source timestamps without adding fractions to epoch Dates. */
export function compareXMLPointTime(left: XMLPointTime, right: XMLPointTime): number {
  return left.timestamp - right.timestamp || left.fraction - right.fraction;
}

/** Keep the remaining decimal fraction separately from epoch-sized Date milliseconds. */
export function parseXMLPointTime(value: string | undefined, acceptUnixMilliseconds = false): XMLPointTime | undefined {
  const unixMilliseconds = acceptUnixMilliseconds && value !== undefined && /^\d{13}$/.test(value);
  const match = value !== undefined ? /[T ]\d{2}:\d{2}:\d{2}(?:\.(\d+))?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(value) : null;
  const digits = match?.[1] ?? '';
  // Date parsers consume only the integral millisecond part. Keep the remaining
  // source digits independent, including long fractional timestamps on GPX wire.
  const dateText = value && digits.length > 3 && match ? value.slice(0, match.index) + match[0].replace(/\.(\d{3})\d+/, '.$1') : value;
  const timestamp = dateText === undefined ? NaN : unixMilliseconds ? Number(dateText) : Date.parse(dateText);

  if (!Number.isFinite(timestamp)) return undefined;
  const fraction = digits.length > 3 ? Number(`0.${digits.slice(3)}`) : 0;
  const precisionMs = unixMilliseconds ? 1 : match ? 10 ** (3 - digits.length) : undefined;

  return { timestamp, fraction, precisionMs: precisionMs && Number.isFinite(precisionMs) ? precisionMs : undefined };
}

export interface XMLRecording {
  sourceId: string;
  times: number[];
  values: (number | null)[];
  invalid: boolean[];
  evidence: (SampleEvidence | undefined)[];
  hasValid: boolean;
  hasHeartRateZero: boolean;
  pointOrder?: number[];
  fieldOrder?: number[];
}

export function appendXMLObservation(recordings: Map<string, XMLRecording>, type: string, observation: XMLObservation, time: number, evidence: SampleEvidence, pointPosition?: number, keepOrder = false): void {
  let recording = recordings.get(type);

  if (!recording) {
    recording = { sourceId: observation.sourceId, times: [], values: [], invalid: [], evidence: [], hasValid: false, hasHeartRateZero: false };
    recordings.set(type, recording);
  }

  const index = recording.values.length;
  const { value, validity, sourceId } = observation;
  recording.hasValid ||= validity === 'valid';
  recording.hasHeartRateZero ||= type === DataHeartRate.type && value === 0;

  if (validity === 'invalid') recording.invalid[index] = true;

  if (sourceId !== recording.sourceId || evidence.segmentId !== undefined || evidence.sourceTrackId !== undefined || evidence.sourceLapId !== undefined || evidence.precisionMs !== undefined || evidence.coordinateQuality) {
    recording.evidence[index] = { ...evidence, sourceId: sourceId === recording.sourceId ? undefined : sourceId };
  }

  recording.times.push(time);
  recording.values.push(value);

  if (pointPosition !== undefined && (keepOrder || !recording.hasValid && !recording.hasHeartRateZero)) {
    (recording.pointOrder ??= []).push(pointPosition);
    (recording.fieldOrder ??= []).push(observation.ordinal ?? 0);
  } else if (recording.pointOrder) {
    recording.pointOrder = undefined;
    recording.fieldOrder = undefined;
  }
}

/** If no primary stream is usable, retain all eligible field readings in original point and field order. */
export function mergeDetachedXMLRecordings(primary: XMLRecording, suppressed: XMLRecording) {
  const rows = [...primary.times.map((_, index) => ({ recording: primary, index })),
    ...suppressed.times.map((_, index) => ({ recording: suppressed, index }))];

  rows.sort((a, b) => a.recording.pointOrder![a.index] - b.recording.pointOrder![b.index] ||
    a.recording.fieldOrder![a.index] - b.recording.fieldOrder![b.index]);
  const ordered = { times: new Array<number>(), values: new Array<number | null>(), invalid: new Array<boolean>(), evidence: new Array<SampleEvidence | undefined>() };

  for (const { recording, index } of rows) {
    ordered.times.push(recording.times[index]);
    ordered.values.push(recording.values[index]);
    ordered.invalid.push(recording.invalid[index]);
    const evidence = recording.evidence[index];
    const sourceId = evidence?.sourceId ?? recording.sourceId;
    ordered.evidence.push(sourceId === primary.sourceId ? evidence : { ...evidence, sourceId });
  }

  return ordered;
}
