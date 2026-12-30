export interface FitNativeField {
  name: string;
  type: number;
  scale?: number;
  offset?: number;
  units?: string;
}

interface FieldLayout {
  profile: FitNativeField;
  supplemental: boolean;
  name: string;
  type: number;
  offset: number;
  width: number;
}

interface DeveloperFieldLayout {
  index: number;
  number: number;
  offset: number;
  width: number;
}

interface DeveloperDescription {
  name: string;
  type: number;
  source: string;
  scale: number;
  offset: number;
  units: string;
}

interface DeveloperObservation {
  readonly value: number | null;
  readonly source: string;
  readonly ordinal: number;
}

interface Definition {
  number: number;
  size: number;
  timestampSize: number;
  littleEndian: boolean;
  fields: readonly FieldLayout[];
  developerFields: readonly DeveloperFieldLayout[];
  descriptionRevision?: number;
  duplicateNames?: ReadonlySet<string>;
  ordinals?: ReadonlyMap<string, number>;
}

export interface FitFieldPresence {
  invalid?: readonly string[];
  sources?: ReadonlyMap<string, string>;
  collisions?: ReadonlyMap<string, readonly DeveloperObservation[]>;
  ordinals?: ReadonlyMap<string, number>;
  time128?: number;
  sensorId?: string;
  fraction?: number;
  compressedCounter?: number;
  accumulatedCounter?: number;
  gpsAccuracy?: number;
}

const baseTypes = ['enum', 'sint8', 'uint8', 'sint16', 'uint16', 'sint32', 'uint32', 'string',
  'float32', 'float64', 'uint8z', 'uint16z', 'uint32z', 'byte'];

const widths = [1, 1, 1, 2, 2, 4, 4, 0, 4, 8, 1, 2, 4, 1];
const byteTypes = new Set([0, 2, 13]);
const supplementalFields = new Set(['time128', 'device_index', 'fractional_cadence', 'compressed_accumulated_power', 'accumulated_power', 'gps_accuracy']);

function isInvalid(view: DataView, offset: number, type: number, width: number, littleEndian: boolean): boolean {
  if (widths[type] !== width || !width) return false;

  switch (type) {
    case 1: return view.getInt8(offset) === 127;
    case 3: return view.getInt16(offset, littleEndian) === 32767;
    case 5: return view.getInt32(offset, littleEndian) === 2147483647;
    case 8: return Number.isNaN(view.getFloat32(offset, littleEndian));
    case 9: return Number.isNaN(view.getFloat64(offset, littleEndian));
    case 10: return view.getUint8(offset) === 0;
    case 11: return view.getUint16(offset, littleEndian) === 0;
    case 12: return view.getUint32(offset, littleEndian) === 0;
    default:
      return width === 1 ? view.getUint8(offset) === 255 :
        width === 2 ? view.getUint16(offset, littleEndian) === 65535 : view.getUint32(offset, littleEndian) === 4294967295;
  }
}

/** Decode only scalar developer fields which collide in the semantic record. */
function developerValue(view: DataView, offset: number, field: FitNativeField, littleEndian: boolean): number {
  let value: number;

  switch (field.type) {
    case 1: value = view.getInt8(offset); break;
    case 3: value = view.getInt16(offset, littleEndian); break;
    case 4: case 11: value = view.getUint16(offset, littleEndian); break;
    case 5: value = view.getInt32(offset, littleEndian); break;
    case 6: case 12: value = view.getUint32(offset, littleEndian); break;
    case 8: value = view.getFloat32(offset, littleEndian); break;
    case 9: value = view.getFloat64(offset, littleEndian); break;
    default: value = view.getUint8(offset);
  }

  if (field.type === 5 && field.units === 'semicircles') return value * (180 / 2147483648);

  if (field.type === 0 || field.type === 13) return value;

  return value / (field.scale ?? 1) - (field.offset ?? 0);
}

/** A bounded wire-layout pass identifies supplied scalar invalid sentinels without
 * copying payload bytes. The semantic decoder remains authoritative for values,
 * and only complete, reconciled prefix records contribute additional evidence. */
export function fitFieldPresence(
  input: ArrayBuffer | Uint8Array, file: any,
  nativeFields: ReadonlyMap<number, FitNativeField>, mappedFields: ReadonlySet<string>,
  getFitBaseTypeId: (value: number) => number | null
): WeakMap<object, FitFieldPresence> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const empty = new WeakMap<object, FitFieldPresence>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = bytes[0];

  if (bytes.length < 12 || (headerSize !== 12 && headerSize !== 14)) return empty;
  const end = Math.min(headerSize + view.getUint32(4, true), bytes.length);
  const definitions: (Definition | undefined)[] = new Array(16);
  const developers = new Map<number, DeveloperDescription>();
  let descriptionRevision = 0;
  const presence = new WeakMap<object, FitFieldPresence>();
  let offset = headerSize, recordIndex = 0, descriptionIndex = 0;

  while (offset < end) {
    const header = bytes[offset++];
    const compressed = (header & 0x80) !== 0;
    const local = compressed ? (header >> 5) & 3 : header & 15;

    if (!compressed && (header & 0x40)) {
      if (offset + 5 > end) return presence;
      const architecture = bytes[offset + 1];

      if (architecture > 1) return presence;
      const number = view.getUint16(offset + 2, architecture === 0);
      const count = bytes[offset + 4];
      offset += 5;
      const fields: FieldLayout[] = [];
      const developerFields: DeveloperFieldLayout[] = [];
      let size = 0, timestampSize = 0;

      if (offset + count * 3 > end) return presence;

      for (let i = 0; i < count; i++, offset += 3) {
        const field = bytes[offset];
        const width = bytes[offset + 1];
        const profile = number === 20 ? nativeFields.get(field) : undefined;
        const type = getFitBaseTypeId(bytes[offset + 2]);

        if (!i && field === 253) timestampSize = width;

        if (profile && type !== null && widths[type] === width &&
          (type === profile.type || byteTypes.has(type) && byteTypes.has(profile.type))) {
          fields.push({ profile, supplemental: supplementalFields.has(profile.name), name: profile.name, type, offset: size, width });
        }

        size += width;
      }

      if (header & 0x20) {
        if (offset >= end) return presence;
        const count = bytes[offset++];

        if (offset + count * 3 > end) return presence;

        for (let i = 0; i < count; i++, offset += 3) {
          const width = bytes[offset + 1];

          if (number === 20) developerFields.push({ index: bytes[offset + 2], number: bytes[offset], offset: size, width });
          size += width;
        }
      }

      definitions[local] = { number, size, timestampSize, littleEndian: architecture === 0, fields, developerFields,
        ordinals: number === 20 ? new Map(fields.map(field => [field.name, field.offset])) : undefined };
      continue;
    }

    const definition = definitions[local];

    if (!definition || (!compressed && (header & 0x20)) || compressed && definition.timestampSize !== 0 && definition.timestampSize !== 4) return presence;
    const payload = offset - (compressed ? definition.timestampSize : 0);
    const next = payload + definition.size;

    if (next > end || next < offset) return presence;
    offset = next;

    if (definition.number === 206) {
      const description = file.field_descriptions?.[descriptionIndex++];

      if (!description || !Number.isInteger(description.developer_data_index) || !Number.isInteger(description.field_definition_number)) continue;
      const key = description.developer_data_index * 256 + description.field_definition_number;
      const type = baseTypes.indexOf(description.fit_base_type_id);
      const base = type >= 0 ? type : getFitBaseTypeId(description.fit_base_type_id);

      if (mappedFields.has(description.field_name) && base !== null && widths[base] !== undefined) {
        developers.set(key, { name: description.field_name, type: base,
          source: `fit:developer:${description.developer_data_index}:${description.field_definition_number}:${description.field_name}`,
          scale: description.scale ?? 1, offset: description.offset ?? 0, units: description.units ?? '' });
      } else developers.delete(key);
      descriptionRevision++;
    } else if (definition.number === 20) {
      const record = file.records[recordIndex++];

      if (!record) return presence;
      let invalid: string[] | undefined;
      let sources: Map<string, string> | undefined;
      let collisions: Map<string, DeveloperObservation[]> | undefined;

      let time128: number | undefined, sensorId: string | undefined, fraction: number | undefined, compressedCounter: number | undefined;
      let accumulatedCounter: number | undefined, gpsAccuracy: number | undefined;

      if (definition.descriptionRevision !== descriptionRevision && definition.developerFields.length) {
        const ordinals = new Map(definition.fields.map(field => [field.name, field.offset]));
        const seen = new Set(ordinals.keys()), duplicates = new Set<string>();

        for (const field of definition.developerFields) {
          const developer = developers.get(field.index * 256 + field.number);

          if (!developer) continue;
          const { name, type } = developer;

          if (seen.has(name)) duplicates.add(name);
          seen.add(name);

          if (widths[type] === field.width && field.width && !ordinals.has(name)) ordinals.set(name, field.offset);
        }

        definition.descriptionRevision = descriptionRevision;
        definition.duplicateNames = duplicates.size ? duplicates : undefined;
        definition.ordinals = ordinals;
      }

      for (let index = 0; index < definition.fields.length; index++) {
        const field = definition.fields[index];
        const duplicate = definition.duplicateNames?.has(field.name);

        if (!field.supplemental && !duplicate && record[field.name] !== undefined) continue;
        const position = payload + field.offset;
        const sentinel = isInvalid(view, position, field.type, field.width, definition.littleEndian);

        if (field.supplemental && !sentinel) {
          switch (field.name) {
            case 'time128': time128 = view.getUint8(position); break;
            case 'device_index': sensorId = String(view.getUint8(position)); break;
            case 'fractional_cadence': fraction = view.getUint8(position) / 128; break;
            case 'compressed_accumulated_power': compressedCounter = view.getUint16(position, definition.littleEndian); break;
            case 'accumulated_power': accumulatedCounter = view.getUint32(position, definition.littleEndian); break;
            case 'gps_accuracy': gpsAccuracy = view.getUint8(position); break;
          }
        }

        if (duplicate) {
          const value = sentinel ? null : developerValue(view, position, field.profile, definition.littleEndian);
          (collisions ??= new Map()).set(field.name, [{ value, source: `fit:record:${field.name}`, ordinal: field.offset }]);
        }

        if (sentinel && record[field.name] === undefined) (invalid ??= []).push(field.name);
      }

      for (let index = 0; index < definition.developerFields.length; index++) {
        const field = definition.developerFields[index];
        const developer = developers.get(field.index * 256 + field.number);

        if (!developer || !field.width || widths[developer.type] !== field.width) continue;
        const sentinel = isInvalid(view, payload + field.offset, developer.type, field.width, definition.littleEndian);

        if (definition.duplicateNames?.has(developer.name)) {
          const value = sentinel ? null : developerValue(view, payload + field.offset, developer, definition.littleEndian);
          const observations = (collisions ??= new Map()).get(developer.name) ?? [];
          observations.push({ value, source: developer.source, ordinal: field.offset });
          collisions.set(developer.name, observations);
        }

        if (sentinel && record[developer.name] === undefined) (invalid ??= []).push(developer.name);

        if (!sentinel && record[developer.name] !== undefined || sentinel && record[developer.name] === undefined) {
          (sources ??= new Map()).set(developer.name, developer.source);
        }
      }

      if (invalid?.length || sources || collisions || time128 !== undefined || sensorId !== undefined || fraction !== undefined || compressedCounter !== undefined || accumulatedCounter !== undefined || gpsAccuracy !== undefined)
        presence.set(record, { invalid, sources, collisions, ordinals: definition.ordinals, time128, sensorId, fraction, compressedCounter, accumulatedCounter, gpsAccuracy });
    }
  }

  return presence;
}
