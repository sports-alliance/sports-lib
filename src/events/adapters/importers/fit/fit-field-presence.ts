interface FieldLayout {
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
}

export interface FitFieldPresence {
  invalid?: readonly string[];
  sources?: ReadonlyMap<string, string>;
  collisions?: ReadonlyMap<string, readonly DeveloperObservation[]>;
}

const baseTypes = ['enum', 'sint8', 'uint8', 'sint16', 'uint16', 'sint32', 'uint32', 'string',
  'float32', 'float64', 'uint8z', 'uint16z', 'uint32z', 'byte'];

const widths = [1, 1, 1, 2, 2, 4, 4, 0, 4, 8, 1, 2, 4, 1];
const byteTypes = new Set([0, 2, 13]);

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
function developerValue(view: DataView, offset: number, field: DeveloperDescription, littleEndian: boolean): number {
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

  if (field.type === 0 || field.type === 13 || !field.scale) return value;

  return value / field.scale - field.offset;
}

/** A bounded wire-layout pass identifies supplied scalar invalid sentinels without
 * copying payload bytes. The semantic decoder remains authoritative for values,
 * and an unreconciled layout contributes no additional evidence. */
export function fitFieldPresence(
  input: ArrayBuffer | Uint8Array, file: any,
  nativeFields: ReadonlyMap<number, { name: string; type: number }>, mappedFields: ReadonlySet<string>,
  getFitBaseTypeId: (value: number) => number | null
): WeakMap<object, FitFieldPresence> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const empty = new WeakMap<object, FitFieldPresence>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = bytes[0];

  if (bytes.length < 12 || (headerSize !== 12 && headerSize !== 14)) return empty;
  const end = headerSize + view.getUint32(4, true);

  if (end > bytes.length) return empty;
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
      if (offset + 5 > end) return empty;
      const architecture = bytes[offset + 1];

      if (architecture > 1) return empty;
      const number = view.getUint16(offset + 2, architecture === 0);
      const count = bytes[offset + 4];
      offset += 5;
      const fields: FieldLayout[] = [];
      const developerFields: DeveloperFieldLayout[] = [];
      let size = 0, timestampSize = 0;

      if (offset + count * 3 > end) return empty;

      for (let i = 0; i < count; i++, offset += 3) {
        const field = bytes[offset];
        const width = bytes[offset + 1];
        const profile = number === 20 ? nativeFields.get(field) : undefined;
        const type = getFitBaseTypeId(bytes[offset + 2]);

        if (!i && field === 253) timestampSize = width;

        if (profile && type !== null && widths[type] === width &&
          (type === profile.type || byteTypes.has(type) && byteTypes.has(profile.type))) {
          fields.push({ name: profile.name, type, offset: size, width });
        }

        size += width;
      }

      if (header & 0x20) {
        if (offset >= end) return empty;
        const count = bytes[offset++];

        if (offset + count * 3 > end) return empty;

        for (let i = 0; i < count; i++, offset += 3) {
          const width = bytes[offset + 1];

          if (number === 20) developerFields.push({ index: bytes[offset + 2], number: bytes[offset], offset: size, width });
          size += width;
        }
      }

      definitions[local] = { number, size, timestampSize, littleEndian: architecture === 0, fields, developerFields };
      continue;
    }

    const definition = definitions[local];

    if (!definition || (!compressed && (header & 0x20)) || compressed && definition.timestampSize !== 0 && definition.timestampSize !== 4) return empty;
    const payload = offset - (compressed ? definition.timestampSize : 0);
    const next = payload + definition.size;

    if (next > end || next < offset) return empty;
    offset = next;

    if (definition.number === 206) {
      const description = file.field_descriptions?.[descriptionIndex++];

      if (!description || !Number.isInteger(description.developer_data_index) || !Number.isInteger(description.field_definition_number)) continue;
      const key = description.developer_data_index * 256 + description.field_definition_number;
      const type = baseTypes.indexOf(description.fit_base_type_id);
      const base = type >= 0 ? type : getFitBaseTypeId(description.fit_base_type_id);

      if (mappedFields.has(description.field_name) && base !== null && widths[base]) {
        developers.set(key, { name: description.field_name, type: base,
          source: `fit:developer:${description.developer_data_index}:${description.field_definition_number}:${description.field_name}`,
          scale: description.scale ?? 1, offset: description.offset ?? 0, units: description.units ?? '' });
      } else developers.delete(key);
      descriptionRevision++;
    } else if (definition.number === 20) {
      const record = file.records[recordIndex++];

      if (!record) return empty;
      let invalid: string[] | undefined;
      let sources: Map<string, string> | undefined;
      let collisions: Map<string, DeveloperObservation[]> | undefined;

      if (definition.descriptionRevision !== descriptionRevision && definition.developerFields.length > 1) {
        const seen = new Set<string>(), duplicates = new Set<string>();

        for (const field of definition.developerFields) {
          const name = developers.get(field.index * 256 + field.number)?.name;

          if (!name) continue;

          if (seen.has(name)) duplicates.add(name);
          seen.add(name);
        }

        definition.descriptionRevision = descriptionRevision;
        definition.duplicateNames = duplicates;
      }

      for (const field of definition.fields) {
        if (record[field.name] === undefined && isInvalid(view, payload + field.offset, field.type, field.width, definition.littleEndian)) {
          (invalid ??= []).push(field.name);
        }
      }

      for (const field of definition.developerFields) {
        const developer = developers.get(field.index * 256 + field.number);

        if (!developer || widths[developer.type] !== field.width) continue;
        const sentinel = isInvalid(view, payload + field.offset, developer.type, field.width, definition.littleEndian);

        if (definition.duplicateNames?.has(developer.name)) {
          const value = sentinel ? null : developerValue(view, payload + field.offset, developer, definition.littleEndian);
          const observations = (collisions ??= new Map()).get(developer.name) ?? [];
          observations.push({ value, source: developer.source });
          collisions.set(developer.name, observations);
        }

        if (sentinel && record[developer.name] === undefined) (invalid ??= []).push(developer.name);

        if (!sentinel && record[developer.name] !== undefined || sentinel && record[developer.name] === undefined) {
          (sources ??= new Map()).set(developer.name, developer.source);
        }
      }

      if (invalid?.length || sources || collisions) presence.set(record, { invalid, sources, collisions });
    }
  }

  return recordIndex === file.records.length && descriptionIndex === (file.field_descriptions?.length ?? 0) ? presence : empty;
}
