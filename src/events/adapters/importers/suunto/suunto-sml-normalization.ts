import { isNumber, isNumberOrString } from '../../../utilities/helpers';
import { parseXMLPointTime, XMLPointTime } from '../xml-native-records';
import { isJSONRecord, SuuntoJSONRecord, SuuntoJSONValue, SuuntoSourceRecord } from './suunto-source-values';

function sourceTimestamp(raw: SuuntoJSONValue | undefined): string | undefined {
  if (isNumber(raw)) {
    const timestamp = new Date(Number(raw));

    return Number.isFinite(+timestamp) ? timestamp.toISOString() : undefined;
  }

  const value = isNumberOrString(raw) && String(raw) === raw && String(raw).trim() ? String(raw) : undefined;

  return parseXMLPointTime(value) ? value : undefined;
}

/** Combine relative elapsed seconds with the supplied anchor without rounding away fractional milliseconds. */
function elapsedPrecision(seconds: number | string): number {
  const decimal = /(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(seconds));

  return 10 ** (3 - (decimal?.[1]?.length ?? 0) + Number(decimal?.[2] ?? 0));
}

function elapsedTimestamp(anchor: XMLPointTime, seconds: number | string): string | undefined {
  if (!Number.isFinite(Number(seconds))) return undefined;
  const milliseconds = Number(seconds) * 1000;
  const integral = Math.floor(milliseconds);
  const fraction = milliseconds - integral + anchor.fraction;
  const elapsedDigits = Math.round(-Math.log10(elapsedPrecision(seconds)));
  const anchorDigits = anchor.precisionMs ? Math.round(-Math.log10(anchor.precisionMs)) : 0;
  const digits = Math.min(12, Math.max(0, elapsedDigits, anchorDigits));
  const scale = 10 ** digits;
  const ticks = Math.round(fraction * scale);
  const timestamp = new Date(anchor.timestamp + integral + Math.floor(ticks / scale));

  if (!Number.isFinite(+timestamp)) return undefined;
  const iso = timestamp.toISOString();

  return digits ? `${iso.slice(0, -1)}${String(ticks % scale).padStart(digits, '0')}Z` : iso;
}

function elapsedSource(raw: SuuntoJSONValue | undefined): string | undefined {
  if (!isNumberOrString(raw)) return undefined;
  const value = String(raw).trim();

  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)) ? value : undefined;
}

/** Only the Pause.State value on a SML event admits the XML spellings. */
function normalizePause(value: SuuntoJSONValue): SuuntoJSONValue {
  if (!isJSONRecord(value)) return value;
  const state = value.State;

  return state === 'True' || state === 'False' ? { ...value, State: state === 'True' } : value;
}

function normalizeEvents(sample: SuuntoJSONRecord, headerSport: boolean): void {
  if (sample.Events === undefined || sample.Events === null) return;
  const source = Array.isArray(sample.Events) ? sample.Events : [sample.Events];
  const events: SuuntoJSONValue[] = [];

  for (const raw of source) {
    if (!isJSONRecord(raw)) continue;
    const { Activity: _sport, Pause, ...rest } = raw;
    const event = headerSport ? rest : { ...raw };

    if (!headerSport) delete event.Pause;

    if (Array.isArray(Pause) && Pause.length) {
      if (Object.keys(event).length) events.push(event);

      for (const observation of Pause) events.push({ Pause: normalizePause(observation) });
    } else {
      if (Pause !== undefined) event.Pause = normalizePause(Pause);

      if (Object.keys(event).length) events.push(event);
    }
  }

  sample.Events = events;
}

function rrValues(raw: SuuntoJSONValue | undefined, commaSeparated: boolean): SuuntoJSONValue[] {
  if (Array.isArray(raw)) return raw;

  if (!isNumberOrString(raw)) return [];
  const value = String(raw).trim();

  if (!value) return [];
  const tokens = value.split(commaSeparated && value.includes(',') ? ',' : /\s+/);

  return tokens.map(token => token.trim() && Number.isFinite(Number(token)) ? Number(token) : null);
}

interface NormalizedSML { payload: SuuntoJSONRecord; sourceRecords: SuuntoSourceRecord[] }

export function normalizeSMLXML(input: SuuntoJSONValue): NormalizedSML {
  if (!isJSONRecord(input) || !isJSONRecord(input.DeviceLog)) throw new Error('Invalid Suunto SML DeviceLog');
  const log = input.DeviceLog;
  const header = log.Header;

  if (!isJSONRecord(header) || !isJSONRecord(log.Samples)) throw new Error('Missing Suunto SML source samples');
  const collection = log.Samples.Sample;
  const rawSamples = Array.isArray(collection) ? collection : [collection];
  const samples: SuuntoJSONRecord[] = [], sourceRecords: SuuntoSourceRecord[] = [{ sourceRecordId: rawSamples.length }];
  let firstUTC: string | undefined, lastUTC: string | undefined, utcCount = 0;

  for (const [sourceRecordId, raw] of rawSamples.entries()) {
    if (!isJSONRecord(raw)) continue;
    samples.push(raw);
    sourceRecords.push({ sourceRecordId });
    const utc = sourceTimestamp(raw.UTC);

    if (utc) {
      firstUTC ??= utc;
      lastUTC = utc;
      utcCount++;
    }
  }

  if (!samples.length) throw new Error('Missing Suunto SML source samples');
  const rawAnchor = firstUTC ?? sourceTimestamp(header.DateTime);
  const anchor = parseXMLPointTime(rawAnchor);

  if (!anchor || !rawAnchor) throw new Error('Missing valid Suunto SML source clock');

  for (const [index, sample] of samples.entries()) {
    normalizeEvents(sample, true);

    const utc = sourceTimestamp(sample.UTC);

    if (utc && isNumber(sample.UTC)) sample.UTC = utc;

    if (sample.TimeISO8601 !== undefined && sample.TimeISO8601 !== null && sample.TimeISO8601 !== '') {
      const explicit = sourceTimestamp(sample.TimeISO8601);

      if (explicit && isNumber(sample.TimeISO8601)) sample.TimeISO8601 = explicit;
      continue;
    }

    const relative = elapsedSource(sample.Time);
    const timestamp = utc ?? (relative !== undefined ? elapsedTimestamp(anchor, relative) : undefined);

    if (timestamp) {
      sample.TimeISO8601 = timestamp;

      if (!utc && relative !== undefined) {
        const precision = Math.max(1e-12, elapsedPrecision(relative));

        if (Number.isFinite(precision) && precision > 0) sourceRecords[index + 1] = { sourceRecordId: sourceRecords[index + 1].sourceRecordId,
          precisionMs: Math.max(anchor.precisionMs ?? precision, precision) };
      }
    }
  }

  log.Samples = [{ Events: [{ Activity: { ActivityType: header.ActivityType } }], TimeISO8601: rawAnchor }, ...samples];

  if (!header.TimeISO8601) header.TimeISO8601 = utcCount > 1 ? lastUTC! : elapsedTimestamp(anchor, Number(header.Duration)) ?? null;

  if (isJSONRecord(log['R-R'])) {
    const rr = log['R-R'];
    const intervals = rrValues(rr.Data, false);

    if (intervals.length) {
      rr.Data = intervals;
      rr.Batches = [{ time: anchor.timestamp, sourceTimeISO8601: rawAnchor, intervals }];
    } else delete log['R-R'];
  }

  for (const field of ['Altitude', 'HR', 'Cadence', 'Speed', 'Power', 'Temperature']) {
    header[field] = header[field] ? [header[field]] : null;
  }

  log.Windows = [{ Window: { Type: 'Activity', ...header } }];

  return { payload: input, sourceRecords };
}

function attributes(raw: SuuntoJSONValue | undefined): SuuntoJSONRecord | undefined {
  if (isJSONRecord(raw)) return raw;

  if (!isNumberOrString(raw) || String(raw) !== raw) return undefined;

  try {
    const decoded = JSON.parse(String(raw));

    return isJSONRecord(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/** SML's JSON envelope can contain a sensor sample, a beat batch, both or neither. */
export function normalizeSMLJSON(input: SuuntoJSONValue): NormalizedSML {
  if (!isJSONRecord(input) || !Array.isArray(input.Samples)) throw new Error('Missing Suunto SML source samples');
  const samples: SuuntoJSONRecord[] = [], batches: SuuntoJSONRecord[] = [], sourceRecords: SuuntoSourceRecord[] = [];

  for (const [sourceRecordId, raw] of input.Samples.entries()) {
    if (!isJSONRecord(raw)) continue;
    const sml = attributes(raw.Attributes)?.['suunto/sml'];

    if (!isJSONRecord(sml)) continue;
    const outerTime = sourceTimestamp(raw.TimeISO8601) ?? sourceTimestamp(raw.UTC);
    const inner = sml.Sample;
    let sourceTime = outerTime;

    if (isJSONRecord(inner)) {
      const sample = { ...inner };

      if (sample.UTC === undefined && raw.UTC !== undefined) sample.UTC = raw.UTC;
      const utc = sourceTimestamp(sample.UTC);
      const explicit = sourceTimestamp(sample.TimeISO8601);
      const timestamp = outerTime ?? utc;

      if (utc && isNumber(sample.UTC)) sample.UTC = utc;

      if (explicit && isNumber(sample.TimeISO8601)) sample.TimeISO8601 = explicit;

      if ((sample.TimeISO8601 === undefined || sample.TimeISO8601 === null || isNumberOrString(sample.TimeISO8601) && !String(sample.TimeISO8601).trim()) && timestamp !== undefined) {
        sample.TimeISO8601 = timestamp;
      }

      normalizeEvents(sample, false);
      samples.push(sample);
      sourceRecords.push({ sourceRecordId });
      sourceTime ??= sourceTimestamp(sample.TimeISO8601) ?? sourceTimestamp(sample.UTC);
    }

    const rr = sml['R-R'];

    if (!isJSONRecord(rr)) continue;
    const intervals = Array.isArray(rr.IBI) ? rr.IBI : rrValues(rr.Data, true);

    if (!intervals.length) continue;
    const timing = parseXMLPointTime(sourceTime);
    const batch: SuuntoJSONRecord = { time: timing?.timestamp ?? null, intervals };

    if (sourceTime !== undefined) batch.sourceTimeISO8601 = sourceTime;
    batches.push(batch);
  }

  if (!samples.length) throw new Error('Missing Suunto SML source measurements');

  const log: SuuntoJSONRecord = { Header: {}, Device: { Name: 'Suunto unknown', Info: { HW: 0, SW: 0, SerialNumber: 0 } }, Windows: [], Samples: samples };

  if (batches.length) log['R-R'] = { Data: [], Batches: batches };

  return { sourceRecords, payload: { DeviceLog: log } };
}
