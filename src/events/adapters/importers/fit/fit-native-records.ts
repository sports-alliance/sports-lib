import { ActivityInterface } from '../../../../activities/activity.interface';
import { NativeTimingEvidence, SampleEvidence } from '../../../../streams/native-stream';
import { DataPower } from '../../../../data/data.power';
import { DataSpeed } from '../../../../data/data.speed';
import { DataCadence } from '../../../../data/data.cadence';
import { DataAccumulatedPower } from '../../../../data/data.accumulated-power';
import { DataHeartRate } from '../../../../data/data.heart-rate';
import { DataStartEvent } from '../../../../data/data.start-event';
import { DataStopEvent } from '../../../../data/data.stop-event';
import { DataStopAllEvent } from '../../../../data/data.stop-all-event';
import { DataLatitudeDegrees } from '../../../../data/data.latitude-degrees';
import { DataLongitudeDegrees } from '../../../../data/data.longitude-degrees';
import { SampleInfo } from '../sample-info.interface';
import type { FITSampleMapper } from './importer.fit.mapper';
import type { addImportedRecordedColumns } from '../import-observations';
import { omittedFitChartMeasurements, omittedMeasurements } from '../omitted-measurement-times';
import { isNumber } from '../../../utilities/helpers';
import type { retainImportedSourceEvidence } from '../../../utilities/imported-source-evidence';
import { GNSS_DEGREES_PRECISION_NUMBER_OF_DECIMAL_PLACES } from '../../../../constants/constants';
import type { FitFieldPresence, FitNativeField, fitFieldPresence } from './fit-field-presence';

// FIT Record field definitions corresponding to the supported normalized mappers.
// A field omitted by the semantic decoder but present in the raw record is an
// explicit invalid observation. A missing definition is no observation at all.
const nativeFields = new Map<number, FitNativeField>([
  [0, { name: 'position_lat', type: 5, units: 'semicircles' }], [1, { name: 'position_long', type: 5, units: 'semicircles' }], [2, { name: 'altitude', type: 4, scale: 5, offset: 500 }], [3, { name: 'heart_rate', type: 2 }], [4, { name: 'cadence', type: 2 }],
  [5, { name: 'distance', type: 6, scale: 100 }], [6, { name: 'speed', type: 4, scale: 1000 }], [7, { name: 'power', type: 4 }], [13, { name: 'temperature', type: 1 }], [29, { name: 'accumulated_power', type: 6 }],
  [28, { name: 'compressed_accumulated_power', type: 4 }], [48, { name: 'time128', type: 2, scale: 128 }], [53, { name: 'fractional_cadence', type: 2, scale: 128 }], [62, { name: 'device_index', type: 2 }],
  [30, { name: 'left_right_balance', type: 2 }], [31, { name: 'gps_accuracy', type: 2 }], [32, { name: 'vertical_speed', type: 3, scale: 1000 }], [39, { name: 'vertical_oscillation', type: 4, scale: 10 }],
  [40, { name: 'stance_time_percent', type: 4, scale: 100 }], [41, { name: 'stance_time', type: 4, scale: 10 }], [43, { name: 'left_torque_effectiveness', type: 2, scale: 2 }], [44, { name: 'right_torque_effectiveness', type: 2, scale: 2 }],
  [45, { name: 'left_pedal_smoothness', type: 2, scale: 2 }], [46, { name: 'right_pedal_smoothness', type: 2, scale: 2 }], [73, { name: 'enhanced_speed', type: 6, scale: 1000 }], [78, { name: 'enhanced_altitude', type: 6, scale: 5, offset: 500 }],
  [83, { name: 'vertical_ratio', type: 4, scale: 100 }], [84, { name: 'stance_time_balance', type: 4, scale: 100 }], [85, { name: 'step_length', type: 4, scale: 10 }], [92, { name: 'depth', type: 6, scale: 1000 }], [93, { name: 'next_stop_depth', type: 6, scale: 1000 }],
  [94, { name: 'next_stop_time', type: 6 }], [95, { name: 'time_to_surface', type: 6 }], [96, { name: 'ndl_time', type: 6 }], [97, { name: 'cns_load', type: 2 }], [98, { name: 'n2_load', type: 4 }],
  [114, { name: 'grit', type: 8 }], [115, { name: 'flow', type: 8 }], [123, { name: 'air_time_remaining', type: 6 }], [124, { name: 'pressure_sac', type: 4, scale: 100 }], [125, { name: 'volume_sac', type: 4, scale: 100 }],
  [126, { name: 'rmv', type: 4, scale: 100 }], [127, { name: 'ascent_rate', type: 5, scale: 1000 }], [129, { name: 'po2', type: 2, scale: 100 }], [137, { name: 'potential_stamina', type: 2 }], [138, { name: 'stamina', type: 2 }]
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

const powerAliases = ['power', 'Power', 'RP_Power'];

function usableField(record: any, field: string, presence: FitFieldPresence | undefined, power: boolean): boolean {
  const collisions = presence?.collisions?.get(field);

  if (collisions) return collisions.some(({ value }) => Number.isFinite(value) && (!power || value! >= 0));
  const value = record[field];

  return Number.isFinite(value) && (!power || value >= 0);
}

function selectFitField(record: any, fields: readonly string[], presence: FitFieldPresence | undefined, power: boolean): string {
  let supplied: string | undefined;

  for (const candidate of fields) {
    if (usableField(record, candidate, presence, power)) return candidate;

    if (!supplied && (presence?.collisions?.has(candidate) || presence?.invalid?.includes(candidate) || isNumber(record[candidate]) || Number.isNaN(record[candidate]))) supplied = candidate;
  }

  return supplied ?? fields[0];
}

/** A name collision requires mapping the actual supplied scalar independently of other aliases. */
function mapFitAlias(mapping: typeof FITSampleMapper[number], record: any, field: string, value: any, info: SampleInfo): number | null {
  const isolated = { ...record };

  for (const alias of mapping.sourceFields) isolated[alias] = undefined;
  isolated[field] = field === 'left_right_balance' && isNumber(value) ? { value: value & 127, right: (value & 128) !== 0 } : value;

  return mapping.getSampleValue(isolated, info);
}

/** The recorded source can own the compatibility metric only when it supplies a usable value. */
export function fitRecordHasMappingValue(record: any, mapping: typeof FITSampleMapper[number], info: SampleInfo, presence?: FitFieldPresence): boolean {
  if (!presence?.collisions && mapping.sourceFields.length === 1) {
    return mapping.dataType === DataCadence.type ? Number.isFinite(record.cadence) : Number.isFinite(mapping.getSampleValue(record, info));
  }

  const field = selectFitField(record, mapping.sourceFields, presence, mapping.dataType === DataPower.type);
  const observations = presence?.collisions?.get(field);
  const usable = (value: any) => mapping.dataType === DataCadence.type ? Number.isFinite(value) : Number.isFinite(mapFitAlias(mapping, record, field, value, info));

  return observations ? observations.some(observation => observation.value !== null && usable(observation.value)) : usable(record[field]);
}

export function hasFitRecordedPower(records: any[], presence: WeakMap<object, FitFieldPresence>): boolean {
  for (const record of records) {
    const fields = presence.get(record);

    if (powerAliases.some(field => usableField(record, field, fields, true))) return true;
  }

  return false;
}

export function hasFitRecordedHeartRate(records: any[], presence: WeakMap<object, FitFieldPresence>): boolean {
  return records.some(record => {
    const collisions = presence.get(record)?.collisions?.get('heart_rate');

    return collisions ? collisions.some(({ value }) => Number.isFinite(value) && value! > 0) :
      Number.isFinite(record.heart_rate) && record.heart_rate > 0;
  });
}

export function addFitRecordedStreams(
  activity: ActivityInterface, records: any[], mappings: typeof FITSampleMapper, info: SampleInfo,
  pauses: NativeTimingEvidence['discontinuities'], invalidFields: WeakMap<object, FitFieldPresence>,
  attach: typeof addImportedRecordedColumns, retain: typeof retainImportedSourceEvidence, mergeGenerated = false, chartOnly = false
): void {
  const start = +activity.startDate;
  const times = new Array<number>(records.length);
  const presence = new Array<FitFieldPresence | undefined>(records.length);
  let ordered = true, previousTime = -Infinity;
  const available = new Set<string>();
  let hasCounter = false, hasAccuracy = false;
  const compressedPowerCounters: { time: number; value: number }[] = [];
  const fractionalCadence: { time: number; value: number; sensorId?: string }[] = [];
  const supplementalCadence = new Map<number, Map<string | undefined, { fraction: number; fractions: number; owners: number }>>();

  for (let index = 0; index < records.length; index++) {
    const record = records[index], fields = invalidFields.get(record);
    const time = +record.timestamp - start;
    times[index] = time;
    presence[index] = fields;
    ordered &&= time >= previousTime;
    previousTime = time;

    if (mappings.length > 3) {
      for (const name of Object.keys(record)) available.add(name);

      if (fields?.invalid) for (const name of fields.invalid) available.add(name);

      if (fields?.collisions) for (const name of fields.collisions.keys()) available.add(name);
    }

    hasCounter ||= fields?.accumulatedCounter !== undefined;
    hasAccuracy ||= fields?.gpsAccuracy !== undefined;

    if (fields?.compressedCounter !== undefined) compressedPowerCounters.push({ time: times[index], value: fields.compressedCounter });

    if (fields?.fraction !== undefined && !usableField(record, 'cadence', fields, false)) {
      const time = times[index], { fraction, sensorId } = fields;
      fractionalCadence.push(sensorId === undefined ? { time, value: fraction } : { time, value: fraction, sensorId });
      const sensors = supplementalCadence.get(time) ?? new Map();
      const supplemental = sensors.get(sensorId) ?? { fraction, fractions: 0, owners: 0 };
      supplemental.fractions++;
      sensors.set(sensorId, supplemental);
      supplementalCadence.set(time, sensors);
    }
  }

  if (supplementalCadence.size) {
    for (let index = 0; index < records.length; index++) {
      const supplemental = supplementalCadence.get(times[index])?.get(presence[index]?.sensorId);

      if (!supplemental) continue;
      const recovered = presence[index]?.collisions?.get('cadence');
      supplemental.owners += recovered?.length ?? (Number.isFinite(records[index].cadence) || presence[index]?.invalid?.includes('cadence') ? 1 : 0);
    }
  }

  // Coordinate field IDs are column-local; retain original Record ownership at
  // tied clocks, where matching by timestamp alone cannot establish an atomic pair.
  const unorderedTies = new Set<number>();

  if (!ordered && mappings.some(mapping => mapping.dataType === DataLatitudeDegrees.type || mapping.dataType === DataLongitudeDegrees.type)) {
    const seen = new Set<number>();

    for (const time of times) {
      if (seen.has(time)) unorderedTies.add(time);
      seen.add(time);
    }
  }

  // Counters have independent source ownership even when power is unselected or absent.
  if (compressedPowerCounters.length) retain(activity, DataAccumulatedPower.type, { times: [], values: [] }, {
    sourceId: 'fit:record:compressed_accumulated_power', timestampPrecisionMs: 1000, discontinuities: pauses, compressedPowerCounters
  });

  for (const mapping of mappings) {
    const cadence = mapping.dataType === DataCadence.type;
    const position = mapping.dataType === DataLatitudeDegrees.type || mapping.dataType === DataLongitudeDegrees.type;
    const power = mapping.dataType === DataPower.type;
    const hasSupplement = cadence && fractionalCadence.length || position && hasAccuracy || power && hasCounter;

    if (available.size && !hasSupplement && !mapping.sourceFields.some(name => available.has(name))) continue;
    // Dense columns borrow the temporary source clock until an omission or
    // additional observation makes their positions diverge.
    let sparseTimes: number[] | undefined;
    const values: (number | null)[] = [];
    const invalidSamples: boolean[] = [];
    const evidenceRows: (SampleEvidence | undefined)[] = [];
    let hasValid = false, hasHeartRateZero = false;
    const activeFields = available.size ? mapping.sourceFields.filter(field => available.has(field)) : mapping.sourceFields;
    const defaultField = activeFields[0] ?? mapping.sourceFields[0], alternativeFields = activeFields.length > 1 ? activeFields : undefined;
    const defaultSource = `fit:record:${defaultField}`;
    let recordingSource: string | undefined;
    const heartRate = mapping.dataType === DataHeartRate.type;
    const counterpart: { time: number; value: number }[] = [];
    const identity = position || power || heartRate || mapping.nativeIdentity === true;
    const balance = defaultField === 'left_right_balance';
    const otherTimes: number[] = [], otherValues: (number | null)[] = [], otherInvalid: boolean[] = [], otherEvidence: (SampleEvidence | undefined)[] = [];
    let otherSource: string | undefined;
    let detachedOrder: { record: number; ordinal: number; index: number; alternative: boolean }[] | undefined = alternativeFields ? [] : undefined;

    for (let index = 0; index < records.length; index++) {
      const record = records[index], fieldPresence = presence[index], invalid = fieldPresence?.invalid;

      const tiedPosition = position && (times[index] === times[index - 1] || times[index] === times[index + 1] || unorderedTies.has(times[index]) ||
        fieldPresence?.collisions?.has('position_lat') || fieldPresence?.collisions?.has('position_long'));

      if (identity && !tiedPosition && !alternativeFields && (recordingSource === undefined || recordingSource === defaultSource) &&
          !fieldPresence?.collisions && !fieldPresence?.sources &&
          fieldPresence?.time128 === undefined && fieldPresence?.sensorId === undefined &&
          (!position || fieldPresence?.gpsAccuracy === undefined) && (!power || fieldPresence?.accumulatedCounter === undefined) &&
          Number.isFinite(record[defaultField]) && (!heartRate || record[defaultField] > 0) && (!power || record[defaultField] >= 0)) {
        recordingSource ??= defaultSource;
        hasValid = true;
        detachedOrder = undefined;

        if (!sparseTimes && values.length !== index) sparseTimes = times.slice(0, values.length);
        sparseTimes?.push(times[index]);
        values.push(record[defaultField]);
        continue;
      }

      const field = alternativeFields ? selectFitField(record, alternativeFields, fieldPresence, power) : defaultField;

      const collisions = fieldPresence?.collisions?.get(field), raw = record[field];
      // Alternative compatible source fields are retained even when the established alias wins projection.

      if (alternativeFields) {
        let alternatives: readonly { value: number | null; source: string; ordinal: number }[] | undefined;

        for (const alias of alternativeFields) {
          if (alias === field) continue;
          const recovered = fieldPresence?.collisions?.get(alias);
          const value = record[alias];

          if (!recovered && !isNumber(value) && !Number.isNaN(value) && !invalid?.includes(alias)) continue;

          const observations = recovered ?? [{ value: (isNumber(value) || Number.isNaN(value)) ? value : null,
            source: fieldPresence?.sources?.get(alias) ?? `fit:record:${alias}`, ordinal: fieldPresence?.ordinals?.get(alias) ?? alternativeFields.indexOf(alias) }];

          alternatives = alternatives ? [...alternatives, ...observations].sort((left, right) => left.ordinal - right.ordinal) : observations;
        }

        for (const observation of alternatives ?? []) {
          otherSource ??= observation.source;

          if (!Number.isFinite(observation.value) || power && observation.value! < 0) otherInvalid[otherTimes.length] = true;

          if (observation.source !== otherSource || fieldPresence?.sensorId !== undefined || fieldPresence?.time128 !== undefined) {
            otherEvidence[otherTimes.length] = { sourceId: observation.source !== otherSource ? observation.source : undefined,
              sensorId: fieldPresence?.sensorId, sourceTime128: fieldPresence?.time128 };
          }

          detachedOrder?.push({ record: index, ordinal: observation.ordinal, index: otherTimes.length, alternative: true });
          otherTimes.push(times[index]); otherValues.push(observation.value);
        }
      }

      if (!collisions && !isNumber(raw) && !Number.isNaN(raw) && !(balance && raw && !Array.isArray(raw)) && !invalid?.includes(field)) {
        const value = power ? fieldPresence?.accumulatedCounter : position ? fieldPresence?.gpsAccuracy : undefined;

        if (value !== undefined) counterpart.push({ time: times[index], value });
        continue;
      }

      for (let ordinal = 0; ordinal < (collisions?.length ?? 1); ordinal++) {
        const observation = collisions?.[ordinal];
        const source = observation?.source ?? fieldPresence?.sources?.get(field) ?? (field === defaultField ? defaultSource : `fit:record:${field}`);
        recordingSource ??= source;
        const rawValue = observation ? observation.value : raw;
        let mapped: number | null;

        if (rawValue == null) mapped = null;
        else if (identity) mapped = rawValue;
        else if (cadence) {
          const supplement = supplementalCadence.get(times[index])?.get(fieldPresence?.sensorId);

          const compatible = supplement?.owners === 1 && supplement.fractions === 1;

          mapped = rawValue + (fieldPresence?.fraction ?? (compatible ? supplement!.fraction : 0));
        } else if (observation || field !== mapping.sourceFields[0] && fieldPresence?.collisions) {
          mapped = mapFitAlias(mapping, record, field, rawValue, info);
        } else mapped = mapping.getSampleValue(record, info);

        const valid = Number.isFinite(mapped) && (!heartRate || mapped! > 0) && (!power || mapped! >= 0);
        const value = (isNumber(mapped) || Number.isNaN(mapped)) ? mapped : (isNumber(rawValue) || Number.isNaN(rawValue)) ? rawValue : null;
        let evidence: SampleEvidence | undefined;

        if (tiedPosition || source !== recordingSource || fieldPresence?.sensorId !== undefined || fieldPresence?.time128 !== undefined ||
            (position && fieldPresence?.gpsAccuracy !== undefined) || (power && fieldPresence?.accumulatedCounter !== undefined)) {
          evidence = {
            sourceId: source !== recordingSource ? source : undefined,
            sourceRecordId: tiedPosition ? index : undefined,
            sensorId: fieldPresence?.sensorId, sourceTime128: fieldPresence?.time128,
            sourceCounter: power ? fieldPresence?.accumulatedCounter : undefined,
            coordinateQuality: position && fieldPresence?.gpsAccuracy !== undefined ? { horizontalAccuracy: fieldPresence.gpsAccuracy } : undefined
          };
        }

        if (!valid) invalidSamples[values.length] = true;

        if (evidence) evidenceRows[values.length] = evidence;

        if (valid) detachedOrder = undefined;
        else detachedOrder?.push({ record: index, ordinal: observation?.ordinal ?? fieldPresence?.ordinals?.get(field) ?? mapping.sourceFields.indexOf(field), index: values.length, alternative: false });
        hasValid ||= valid;
        hasHeartRateZero ||= heartRate && value === 0;

        if (!sparseTimes && values.length !== index) sparseTimes = times.slice(0, values.length);
        sparseTimes?.push(times[index]);
        values.push(value);
      }
    }

    const sampleTimes = sparseTimes ?? (values.length === times.length ? times : times.slice(0, values.length));
    const preserveGenerated = mergeGenerated && activity.hasStreamData(mapping.dataType);
    const omissions = chartOnly && ordered ? omittedFitChartMeasurements : omittedMeasurements;
    const columns = { times: sampleTimes, values, invalid: invalidSamples, evidence: evidenceRows, ordered };

    const timing: NativeTimingEvidence = {
      sourceId: recordingSource, timestampPrecisionMs: 1000, discontinuities: pauses,
      omittedMeasurements: (power || heartRate || mapping.dataType === DataSpeed.type) && hasValid ? omissions(times, sampleTimes) : undefined,
      counterObservations: power && counterpart.length ? counterpart : undefined,
      coordinateAccuracy: position && counterpart.length ? counterpart : undefined,
      fractionalCadence: cadence && fractionalCadence.length ? fractionalCadence : undefined,
      compressedPowerCounters: (power || mapping.dataType === DataAccumulatedPower.type) && compressedPowerCounters.length ? compressedPowerCounters : undefined
    };

    if (!hasValid && (!hasHeartRateZero && !preserveGenerated || heartRate && preserveGenerated)) {
      if (otherTimes.length && detachedOrder) {
        // Both alias groups belong to detached evidence in their original wire order.
        detachedOrder.sort((left, right) => left.record - right.record || left.ordinal - right.ordinal);
        const ordered = { times: new Array<number>(), values: new Array<number | null>(), invalid: new Array<boolean>(), evidence: new Array<SampleEvidence | undefined>() };

        for (const entry of detachedOrder) {
          const { index, alternative } = entry;
          const evidence = otherEvidence[index];
          ordered.times.push(alternative ? otherTimes[index] : sampleTimes[index]);
          ordered.values.push(alternative ? otherValues[index] : values[index]);
          ordered.invalid.push(alternative ? otherInvalid[index] : invalidSamples[index]);
          ordered.evidence.push(alternative ? { ...evidence, sourceId: evidence?.sourceId ?? otherSource } : evidenceRows[index]);
        }

        retain(activity, mapping.dataType, ordered, timing);
      } else if (values.length || timing.counterObservations?.length || timing.coordinateAccuracy?.length || timing.fractionalCadence?.length) retain(activity, mapping.dataType, columns, timing);
      continue;
    }

    if (otherTimes.length) retain(activity, mapping.dataType, { times: otherTimes, values: otherValues, invalid: otherInvalid, evidence: otherEvidence }, { sourceId: otherSource, timestampPrecisionMs: 1000, discontinuities: pauses });
    const stream = attach(activity, mapping.dataType, columns, timing, position ? GNSS_DEGREES_PRECISION_NUMBER_OF_DECIMAL_PLACES : undefined, preserveGenerated);
    // HR zero is a historical visible dropout marker; it remains invalid native evidence.

    if (stream && hasHeartRateZero && !preserveGenerated) stream.applyHeartRateZeroProjection();
  }
}
