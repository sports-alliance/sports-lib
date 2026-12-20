/** Values supplied in a DeviceLog JSON record, including unmapped sensor payload. */
export type SuuntoJSONValue = string | number | boolean | null | SuuntoJSONValue[] | SuuntoJSONRecord;

export interface SuuntoJSONRecord { [key: string]: SuuntoJSONValue }

/** Adapter-owned positional evidence kept outside the normalized source payload. */
export interface SuuntoSourceRecord {
  readonly sourceRecordId: number;
  readonly precisionMs?: number;
}

export function isJSONRecord(value: SuuntoJSONValue | undefined): value is SuuntoJSONRecord {
  return value !== null && value !== undefined && Object(value) === value && !Array.isArray(value);
}
