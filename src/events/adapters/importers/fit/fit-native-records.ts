import { ActivityInterface } from '../../../../activities/activity.interface';
import { NativeTimingEvidence, SampleEvidence } from '../../../../streams/native-stream';
import { DataPower } from '../../../../data/data.power';
import { DataCadence } from '../../../../data/data.cadence';
import { DataAccumulatedPower } from '../../../../data/data.accumulated-power';
import { coalesceFitRecords } from './fit-records';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataStopAllEvent } from '../../../../data/data.stop-all-event';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { SampleInfo } from '../sample-info.interface';
import type { FITSampleMapper } from './importer.fit.mapper';
import type { addImportedRecordedColumns } from '../import-observations';
import { isNumber } from '../../../utilities/helpers';
import { GNSS_DEGREES_PRECISION_NUMBER_OF_DECIMAL_PLACES } from '../../../../constants/constants';
import type { FitFieldPresence, fitFieldPresence } from './fit-field-presence';

// FIT Record field definitions corresponding to the supported normalized mappers.
// A field omitted by the semantic decoder but present in the raw record is an
// explicit invalid observation. A missing definition is no observation at all.
const nativeFields = new Map<number, { name: string; type: number }>([
  [0, { name: 'position_lat', type: 5 }], [1, { name: 'position_long', type: 5 }], [2, { name: 'altitude', type: 4 }], [3, { name: 'heart_rate', type: 2 }], [4, { name: 'cadence', type: 2 }],
  [5, { name: 'distance', type: 6 }], [6, { name: 'speed', type: 4 }], [7, { name: 'power', type: 4 }], [13, { name: 'temperature', type: 1 }], [29, { name: 'accumulated_power', type: 6 }],
  [30, { name: 'left_right_balance', type: 2 }], [31, { name: 'gps_accuracy', type: 2 }], [32, { name: 'vertical_speed', type: 3 }], [39, { name: 'vertical_oscillation', type: 4 }],
  [40, { name: 'stance_time_percent', type: 4 }], [41, { name: 'stance_time', type: 4 }], [43, { name: 'left_torque_effectiveness', type: 2 }], [44, { name: 'right_torque_effectiveness', type: 2 }],
  [45, { name: 'left_pedal_smoothness', type: 2 }], [46, { name: 'right_pedal_smoothness', type: 2 }], [73, { name: 'enhanced_speed', type: 6 }], [78, { name: 'enhanced_altitude', type: 6 }],
  [83, { name: 'vertical_ratio', type: 4 }], [84, { name: 'stance_time_balance', type: 4 }], [85, { name: 'step_length', type: 4 }], [92, { name: 'depth', type: 6 }], [93, { name: 'next_stop_depth', type: 6 }],
  [94, { name: 'next_stop_time', type: 6 }], [95, { name: 'time_to_surface', type: 6 }], [96, { name: 'ndl_time', type: 6 }], [97, { name: 'cns_load', type: 2 }], [98, { name: 'n2_load', type: 4 }],
  [114, { name: 'grit', type: 8 }], [115, { name: 'flow', type: 8 }], [123, { name: 'air_time_remaining', type: 6 }], [124, { name: 'pressure_sac', type: 4 }], [125, { name: 'volume_sac', type: 4 }],
  [126, { name: 'rmv', type: 4 }], [127, { name: 'ascent_rate', type: 5 }], [129, { name: 'po2', type: 2 }], [137, { name: 'potential_stamina', type: 2 }], [138, { name: 'stamina', type: 2 }]
]);

/** Capture wire-level field presence without retaining raw decoder payloads. */
export function fitInvalidFields(input: ArrayBuffer | Uint8Array, file: any, readPresence: typeof fitFieldPresence,
  getFitBaseTypeId: (value: number) => number | null, mappedFields: ReadonlySet<string>): WeakMap<object, FitFieldPresence> {
  return readPresence(input, file, nativeFields, mappedFields, getFitBaseTypeId);
}

export function fitPauseEvidence(activity: ActivityInterface, sourceEvents: readonly { event: string; event_type: string; timestamp: Date }[]): NativeTimingEvidence['discontinuities'] {
  const end = +activity.endDate - +activity.startDate;

  const events = activity.getAllEvents().filter(event =>
    [DataStartEvent.type, DataStopEvent.type, DataStopAllEvent.type].includes(event.getType())).sort((a, b) => a.timestamp - b.timestamp);

  const sourceTimes = new Map<string, number>();

  for (const event of sourceEvents) {
    const time = +event.timestamp - +activity.startDate;

    if (event.event !== 'timer' || !Number.isFinite(time) || time < 0 || time > end) continue;

    if (event.event_type !== 'start' && !['stop', 'stop_all', 'stop_disable', 'stop_disable_all'].includes(event.event_type)) continue;
    const starts = event.event_type === 'start';
    sourceTimes.set(`${starts}:${Math.round(time / 1000)}`, time);
  }

  const pauses: { start: number; end: number }[] = [];
  let pausedAt: number | undefined;

  for (const event of events) {
    const starts = event.getType() === DataStartEvent.type;
    const time = sourceTimes.get(`${starts}:${event.timestamp}`) ?? Math.max(0, Math.min(end, event.timestamp * 1000));

    if (starts) {
      if (pausedAt !== undefined) pauses.push({ start: pausedAt, end: time });
      pausedAt = undefined;
    } else pausedAt ??= time;
  }

  if (pausedAt !== undefined && pausedAt < end) pauses.push({ start: pausedAt, end });

  return pauses.length ? pauses : undefined;
}

export function addFitRecordedStreams(
  activity: ActivityInterface, records: any[], mappings: typeof FITSampleMapper, info: SampleInfo,
  pauses: NativeTimingEvidence['discontinuities'], invalidFields: WeakMap<object, FitFieldPresence>,
  attach: typeof addImportedRecordedColumns, mergeGenerated = false
): void {
  const start = +activity.startDate;
  const times = Float64Array.from(records, record => +record.timestamp - start);
  const invalidByRecord = records.map(record => invalidFields.get(record));
  const available = new Set<string>();

  if (mappings.length > 3) {
    for (let index = 0; index < records.length; index++) {
      for (const name of Object.keys(records[index])) available.add(name);

      for (const name of invalidByRecord[index]?.invalid ?? []) available.add(name);
    }
  }

  for (const mapping of mappings) {
    if (available.size && !mapping.sourceFields.some(name => available.has(name))) continue;
    const sampleTimes: number[] = [];
    const values: (number | null)[] = [];
    const invalidSamples: boolean[] = [];
    const evidenceRows: (SampleEvidence | undefined)[] = [];
    let hasValid = false, hasHeartRateZero = false;
    const defaultField = mapping.sourceFields[0];
    let recordingSource: string | undefined;
    const position = mapping.dataType === DataLatitudeDegrees.type || mapping.dataType === DataLongitudeDegrees.type;
    const power = mapping.dataType === DataPower.type;
    const heartRate = mapping.dataType === DataHeartRate.type;
    const cadence = mapping.dataType === DataCadence.type;
    const fractionalCadence: { time: number; value: number }[] = [];
    const compressedPowerCounters: { time: number; value: number }[] = [];
    const supplementalCadence = new Map<number, { fraction: number; fractions: number; owners: number }>();

    if (cadence) {
      for (let index = 0; index < records.length; index++) {
        const record = records[index];

        if (!Number.isFinite(record.fractional_cadence) || record.cadence !== undefined) continue;
        const time = times[index];
        fractionalCadence.push({ time, value: record.fractional_cadence });
        const evidence = supplementalCadence.get(time) ?? { fraction: record.fractional_cadence, fractions: 0, owners: 0 };
        evidence.fractions++;
        supplementalCadence.set(time, evidence);
      }

      if (supplementalCadence.size) {
        for (let index = 0; index < records.length; index++) {
          const evidence = supplementalCadence.get(times[index]);

          if (evidence && (Number.isFinite(records[index].cadence) || invalidByRecord[index]?.invalid?.includes('cadence'))) evidence.owners++;
        }
      }
    }

    const defaultSource = `fit:record:${defaultField}`;
    const sourceNames = mapping.sourceFields.length > 1 ? new Map(mapping.sourceFields.map(field => [field, `fit:record:${field}`])) : undefined;
    const counterpart: { time: number; value: number }[] = [];

    for (let index = 0; index < records.length; index++) {
      const record = records[index];

      if ((power || mapping.dataType === DataAccumulatedPower.type) && Number.isFinite(record.compressed_accumulated_power)) {
        compressedPowerCounters.push({ time: times[index], value: record.compressed_accumulated_power });
      }
      // Alias precedence is scoped to the original record. A fractional cadence
      // is a supplement to a supplied cadence, never an independent observation.

      let field = defaultField;
      const fieldPresence = invalidByRecord[index];
      const invalid = fieldPresence?.invalid;

      if (mapping.sourceFields.length > 1) {
        field = mapping.sourceFields.find(name => isNumber(record[name]) || fieldPresence?.collisions?.has(name)) ??
          mapping.sourceFields.find(name => record[name] !== undefined || invalid?.includes(name)) ?? defaultField;
      }

      const collisions = fieldPresence?.collisions?.get(field);

      if (record[field] === undefined && !invalid?.includes(field) && !collisions?.length) {
        const value = power ? record.accumulated_power : position ? record.gps_accuracy : undefined;

        if (Number.isFinite(value)) counterpart.push({ time: times[index], value });
        continue;
      }

      for (let ordinal = 0; ordinal < (collisions?.length ?? 1); ordinal++) {
        const observation = collisions?.[ordinal];
        const source = observation?.source ?? fieldPresence?.sources?.get(field) ?? (field === defaultField ? defaultSource : sourceNames!.get(field)!);
        recordingSource ??= source;
        const supplemental = cadence ? supplementalCadence.get(times[index]) : undefined;
        const rawValue = observation ? observation.value : record[field];
        let mapped = observation ? observation.value === null ? null : mapping.getSampleValue({ ...record, [field]: observation.value }, info) : mapping.getSampleValue(record, info);

        if (supplemental?.owners === 1 && supplemental.fractions === 1 && !Number.isFinite(record.fractional_cadence) && Number.isFinite(mapped)) {
          mapped = mapped! + supplemental.fraction;
        }

        const numericMapped = isNumber(mapped) || Number.isNaN(mapped);
        const numericRaw = isNumber(rawValue) || Number.isNaN(rawValue);

        if (!numericMapped && !numericRaw && rawValue != null && !invalid?.includes(field) && !observation) continue;
        const valid = Number.isFinite(mapped) && (!heartRate || mapped! > 0);
        const value = position && Number.isFinite(rawValue) ? rawValue : numericMapped ? mapped : numericRaw ? rawValue : null;

        let evidence: SampleEvidence | undefined;

        if (source !== recordingSource || record.device_index !== undefined || record.time128 !== undefined ||
            (position && Number.isFinite(record.gps_accuracy)) ||
            (power && Number.isFinite(record.accumulated_power))) {
          evidence = {
            sourceId: source !== recordingSource ? source : undefined,
            sensorId: record.device_index === undefined ? undefined : String(record.device_index),
            sourceTime128: Number.isFinite(record.time128) ? record.time128 * 128 : undefined,
            sourceCounter: power && Number.isFinite(record.accumulated_power) ? record.accumulated_power : undefined,
            coordinateQuality: position && Number.isFinite(record.gps_accuracy) ? { horizontalAccuracy: record.gps_accuracy } : undefined
          };
        }

        if (!valid) invalidSamples[values.length] = true;

        if (evidence) evidenceRows[values.length] = evidence;
        hasValid ||= valid;
        hasHeartRateZero ||= heartRate && value === 0;
        sampleTimes.push(times[index]);
        values.push(value);
      }
    }
    // FIT definitions often carry unused fields with only invalid placeholders.
    // Keep established stream availability when no usable observation exists.

    const preserveGenerated = mergeGenerated && activity.hasStreamData(mapping.dataType);

    if (!hasValid && !hasHeartRateZero && !preserveGenerated) continue;

    const stream = attach(activity, mapping.dataType, {
      times: sampleTimes, values, invalid: invalidSamples, evidence: evidenceRows
    }, {
      sourceId: recordingSource, timestampPrecisionMs: 1000, discontinuities: pauses,
      counterObservations: power && counterpart.length ? counterpart : undefined,
      coordinateAccuracy: position && counterpart.length ? counterpart : undefined,
      fractionalCadence: fractionalCadence.length ? fractionalCadence : undefined,
      compressedPowerCounters: compressedPowerCounters.length ? compressedPowerCounters : undefined
    }, position ? GNSS_DEGREES_PRECISION_NUMBER_OF_DECIMAL_PLACES : undefined, preserveGenerated);
    // HR zero is a historical visible dropout marker; it remains invalid native evidence.

    if (stream && supplementalCadence.size && !preserveGenerated) {
      const projection = stream.getUnfilteredData().slice();

      for (const record of coalesceFitRecords(records)) {
        const value = mapping.getSampleValue(record, info);

        const index = Math.round((+record.timestamp - start) / 1000);

        if (Number.isFinite(value) && projection[index] !== null) projection[index] = value;
      }

      stream.setCompatibilityTransform(projection);
    }

    if (stream && hasHeartRateZero && !preserveGenerated) {
      const projection = stream.getUnfilteredData().slice();

      for (let index = 0; index < values.length; index++) {
        const slot = Math.round(sampleTimes[index] / 1000);
        projection[slot] = invalidSamples[index] && values[index] !== 0 ? null : values[index];
      }

      stream.setCompatibilityTransform(projection);
    }
  }
}
