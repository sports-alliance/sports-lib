import { suuntoPacketOmissions, suuntoPacketSections } from './suunto-packet-timing';
import type { SuuntoJSONRecord } from './suunto-source-values';

const row = (time: number, sample: SuuntoJSONRecord) => ({ time, sample });

function validField(field: string, value: number): boolean {
  return Number.isFinite(value) && (field === 'HR' || field === 'Temperature' ? value > 0 : value >= 0);
}

function omissions(rows: ReturnType<typeof row>[], target: string, breaks?: { start: number; end: number }[]) {
  const observations = rows.filter(packet => Object.prototype.hasOwnProperty.call(packet.sample, target));
  const values = observations.map(packet => packet.sample[target] === null ? null : Number(packet.sample[target]));

  const recording = {
    times: observations.map(packet => packet.time),
    values,
    invalid: values.map(value => value !== null && !validField(target, value))
  };

  const packets = rows.map(packet => ({ time: packet.time,
    fields: Object.keys(packet.sample).filter(field => packet.sample[field] !== null && validField(field, Number(packet.sample[field]))) }));

  return suuntoPacketOmissions(suuntoPacketSections(packets, breaks), target, recording)?.[0].times ?? [];
}

it('keeps locally aligned missing packet rows and recognizes explicit missing fields as supplied positions', () => {
  const packets = Array.from({ length: 10 }, (_, index) => row(index * 1000 + 0.125,
    index === 4 ? { Cadence: 1.5 } : index === 6 ? { Speed: null, Cadence: 1.5 } : { Speed: 3, Cadence: 1.5 }));

  packets.push(row(3000.125, { HR: 2 }));
  packets.push(row(3200.125, { Temperature: 290 }));
  expect(omissions(packets, 'Speed')).toEqual([4000.125]);
});

it('keeps uncertainty when lower-rate measurements repeatedly share actual source packets', () => {
  const packets = Array.from({ length: 12 }, (_, index) => row(index * 1000,
    index % 2 === 0 ? { HR: 2, Power: 100 } : { Power: 100 }));

  expect(omissions(packets, 'HR')).toEqual([1000, 3000, 5000, 7000, 9000, 11000]);
});

it('retains shared packet uncertainty when recurring same-clock fields arrive in complementary rows', () => {
  const packets = Array.from({ length: 12 }, (_, index) => row(index * 1000, { Power: 100 }));

  for (let index = 0; index < 12; index += 2) packets.push(row(index * 1000, { HR: 2 }));
  expect(omissions(packets, 'HR')).toEqual([1000, 3000, 5000, 7000, 9000, 11000]);
});

it('finds an aligned omission even in independently supplied complementary packets', () => {
  const packets = Array.from({ length: 12 }, (_, index) => row(index * 1000 + 0.25, { Power: 100 }));

  for (let index = 0; index < 12; index++) if (index !== 5) packets.push(row(index * 1000 + 0.25, { HR: 2 }));
  expect(omissions(packets, 'HR')).toEqual([5000.25]);
});

it('does not turn a confirmed delivery-rate change into omitted measurements', () => {
  const times = [0, 1000, 2000, 3000, 4000, 5000, 7000, 9000, 11000, 13000, 15000];
  const packets = times.map(time => row(time, { HR: 2 }));
  packets.push(...[6000, 8000, 10000, 12000, 14000].map(time => row(time, { Speed: 3 })));
  expect(omissions(packets, 'HR')).toEqual([]);
});

it('uses each uninterrupted clock independently and retains truly sparse ambiguity', () => {
  const times = [0, 1000, 2000, 3000, 10000.25, 12000.25, 14000.25, 16000.25];
  const packets = times.map(time => row(time, { HR: 2 }));
  packets.push(row(12000, { Speed: 3 }), row(13000, { Temperature: 290 }));
  expect(omissions(packets, 'HR', [{ start: 4000, end: 10000 }])).toEqual([]);
  expect(omissions([row(0, { HR: 2 }), row(1000, { Power: 100 }), row(4000, { HR: 2 })], 'HR')).toEqual([1000]);
});

it.each(['Speed', 'HR'])('treats split, recurring and additional same-time companion fields alike for %s', target => {
  for (const extra of ['none', 'all', 'target-only']) {
    const packets = Array.from({ length: 12 }, (_, index) => {
      const time = index * 1000;
      const fields = [row(time, { Power: 100 })];

      if (index % 2 === 0) fields.push(row(time, { [target]: 2 }));

      if (extra === 'all' || extra === 'target-only' && index % 2 === 0) fields.push(row(time, { Temperature: 290 }));

      return fields;
    }).flat();

    expect(omissions(packets, target)).toEqual([1000, 3000, 5000, 7000, 9000, 11000]);
    expect(omissions(packets.slice().reverse(), target)).toEqual([1000, 3000, 5000, 7000, 9000, 11000]);
  }
});

it.each(['Speed', 'HR'])('does not infer %s cadence across invalid or missing target evidence', target => {
  for (const border of [-1, null, 0, 2]) {
    const packets = [row(0, { [target]: 2 }), row(2000, { [target]: 2 }), row(4000, { [target]: border }),
      row(6000, { [target]: 2 }), row(7000, { Temperature: 290 }), row(8000, { [target]: 2 })];

    const valid = border === 2 || border === 0 && target === 'Speed';

    expect(omissions(packets, target)).toEqual(valid ? [] : [7000]);
    const reversedTime = packets.map(packet => ({ ...packet, time: 8000 - packet.time }));

    expect(omissions(reversedTime, target)).toEqual(valid ? [] : [1000]);
  }
});

it.each(['Speed', 'HR'])('does not use empty or invalid companion fields to join independent %s clocks', target => {
  for (const value of [null, 'bad', 0]) {
    const packets = Array.from({ length: 24 }, (_, index) => {
      const time = index * 1000, offset = index % 2 === 0 ? 100 : 350;

      return [row(time, { Cadence: 1.5, Temperature: value }), row(time + offset, { [target]: 3, Temperature: value })];
    }).flat();

    expect(omissions(packets, target)).toEqual([]);
  }
});
