import { FitBaseType as B, FitEncoder } from 'fit-file-parser/encoder';
import { getFitBaseTypeId } from 'fit-file-parser/raw';
import { fitFieldPresence } from './fit-field-presence';
import { fitInvalidFields } from './fit-native-records';

const start = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
const timestamp = (second: number) => [0, 8, 16, 24].map(shift => ((start + second) >>> shift) & 255);

function fixture(): ArrayBuffer {
  const encoder = new FitEncoder();

  for (const [index, name, type] of [[0, 'power', B.Uint16], [1, 'power', B.Uint16], [2, 'cadence', B.Uint8]] as const) {
    const encoded = FitEncoder.string(name);
    encoder.writeMessage(206, [
      { number: 0, size: 1, baseType: B.Uint8, value: index },
      { number: 1, size: 1, baseType: B.Uint8, value: 5 },
      { number: 2, size: 1, baseType: B.Uint8, value: type },
      { number: 3, size: encoded.length, baseType: B.String, value: encoded }
    ], 3);
  }

  const descriptors = encoder.close();

  const messages = [
    ...descriptors.subarray(descriptors[0], -2),
    0x61, 0, 0, 20, 0, 4, 253, 4, B.Uint32, 7, 2, B.Uint16, 3, 1, B.Uint8, 48, 1, B.Uint8,
    3, 5, 2, 0, 5, 2, 1, 5, 2, 2,
    1, ...timestamp(0), 0, 0, 255, 64, 255, 255, 0, 0, 255, 255,
    1, ...timestamp(1), 255, 255, 120, 255, 210, 0, 255, 255, 1, 2,
    0x41, 0, 0, 20, 0, 2, 253, 4, B.Uint32, 4, 1, B.Uint8,
    1, ...timestamp(2), 255,
    1, ...timestamp(3), 0
  ];

  const bytes = new Uint8Array(12 + messages.length + 2);
  const view = new DataView(bytes.buffer);

  bytes.set([12, 0x20, 1, 0]);
  view.setUint32(4, messages.length, true);
  bytes.set([0x2e, 0x46, 0x49, 0x54], 8);
  bytes.set(messages, 12);
  view.setUint16(bytes.length - 2, FitEncoder.calculateCRC(bytes.subarray(0, -2)), true);

  return bytes.buffer;
}

it('keeps wire order, zeroes, sentinels, unsupported developer widths and redefined fields distinct', async () => {
  const bytes = fixture();
  const { default: FitFileParser } = await import('fit-file-parser');
  const parser = new FitFileParser({ force: true, mode: 'both' });
  const file = await parser.parseAsync(bytes);
  const records = file.records ?? [];
  const presence = fitInvalidFields(bytes, file, fitFieldPresence, getFitBaseTypeId, new Set(['power', 'cadence']));
  const [first, second, omitted, valid] = records.map(record => presence.get(record));

  expect(records).toHaveLength(4);
  expect(first?.invalid).toEqual(['heart_rate']);
  expect(first?.time128).toBe(64);
  expect(first?.collisions?.get('power')).toEqual([
    { value: 0, source: 'fit:record:power', ordinal: 4 },
    { value: null, source: 'fit:developer:0:5:power', ordinal: 8 },
    { value: 0, source: 'fit:developer:1:5:power', ordinal: 10 }
  ]);
  expect(first?.sources?.get('power')).toBe('fit:developer:1:5:power');
  expect(first?.sources?.has('cadence')).toBe(false);
  expect(second?.collisions?.get('power')).toEqual([
    { value: null, source: 'fit:record:power', ordinal: 4 },
    { value: 210, source: 'fit:developer:0:5:power', ordinal: 8 },
    { value: null, source: 'fit:developer:1:5:power', ordinal: 10 }
  ]);
  expect(second?.time128).toBeUndefined();
  expect(omitted?.invalid).toEqual(['cadence']);
  expect(omitted?.sources).toBeUndefined();
  expect(omitted?.collisions).toBeUndefined();
  expect(valid).toBeUndefined();
});
