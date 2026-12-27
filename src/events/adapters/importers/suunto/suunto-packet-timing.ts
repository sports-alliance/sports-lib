import { compareProducts, shiftRecordingTime } from '../../../../streams/recording-clock';
import type { NativeTimingEvidence } from '../../../../streams/native-stream';
import { adjacentPeriod, atLeastGuardedGap, initialPeriod, periodCount } from '../../../utilities/native-continuity';
import { omittedMeasurements } from '../omitted-measurement-times';

export interface SuuntoPacketRow {
  time: number;
  fields: readonly string[];
}

interface SuuntoPacket {
  time: number;
  fields: Set<string>;
}

interface PacketRecording {
  times: readonly number[];
  values: readonly (number | null)[];
  invalid: readonly boolean[];
}

/** Group only eligible source fields at an exact timestamp for packet membership.
 * Actual timer interruptions prevent one section from assigning the clock of another. */
export function suuntoPacketSections(rows: SuuntoPacketRow[], breaks?: NativeTimingEvidence['discontinuities']): SuuntoPacket[][] {
  rows.sort((a, b) => a.time - b.time);
  const boundaries = [...new Set(breaks?.flatMap(range => [range.start, range.end]))].sort((a, b) => a - b);
  const sections: SuuntoPacket[][] = [];
  let section: SuuntoPacket[] = [], boundary = 0;

  for (const row of rows) {
    if (boundary < boundaries.length && row.time >= boundaries[boundary]) {
      if (section.length) sections.push(section);
      section = [];

      while (boundary < boundaries.length && row.time >= boundaries[boundary]) boundary++;
    }

    let packet = section[section.length - 1];

    if (packet?.time !== row.time) {
      packet = { time: row.time, fields: new Set() };
      section.push(packet);
    }

    for (const field of row.fields) packet.fields.add(field);
  }

  if (section.length) sections.push(section);

  return sections;
}

/** One recurring companion field establishes the same conservative packet
 * opportunity even when additional fields have an independent slower clock. */
function sharedPacket(packet: SuuntoPacket, supplied: readonly SuuntoPacket[], target: string, previous: number): boolean {
  if (supplied.length < 2) return false;
  const first = Math.max(0, Math.min(previous - 1, supplied.length - 3));
  const nearby = supplied.slice(first, first + 3);

  return [...nearby[0].fields].some(field => field !== target && packet.fields.has(field) && nearby.every(member => member.fields.has(field)));
}

function expectedPosition(time: number, anchor: number, period: number | undefined): boolean {
  if (period === undefined) return false;
  const elapsed = Math.abs(shiftRecordingTime(time, -anchor));
  const steps = periodCount(elapsed, period);

  return steps > 0 && compareProducts(elapsed, 1, period, steps) === 0;
}

/** Resolve omitted fields from actual source packets and independent local
 * clock context, keeping inconclusive sparse contexts conservative. */
function collectOmissions(section: readonly SuuntoPacket[], target: string, observed: ReadonlySet<number>, omitted: number[]): void {
  const supplied = section.filter(packet => observed.has(packet.time));
  const times = supplied.map(packet => packet.time);
  let next = 0, priorIndex: number | undefined;
  let beforePeriod: number | undefined, afterPeriod: number | undefined;

  for (const packet of section) {
    if (!packet.fields.size || observed.has(packet.time)) continue;

    while (next < times.length && times[next] < packet.time) next++;
    const previous = next - 1;

    if (sharedPacket(packet, supplied, target, previous)) {
      omitted.push(packet.time);
      continue;
    }

    if (priorIndex !== previous) {
      priorIndex = previous;
      beforePeriod = previous >= 0 ? adjacentPeriod(times, previous, -1) : undefined;
      afterPeriod = next < times.length ? adjacentPeriod(times, next, 1) : undefined;

      // A short uninterrupted section may establish one regular clock
      // across the candidate without two complete one-sided contexts.
      if (beforePeriod === undefined && afterPeriod === undefined) {
        const period = initialPeriod(times.slice(Math.max(0, previous - 1), next + 3))?.periodMs;

        if (previous >= 0) beforePeriod = period;

        if (next < times.length) afterPeriod = period;
      }
    }

    if (beforePeriod === undefined && afterPeriod === undefined) {
      omitted.push(packet.time);
      continue;
    }

    // A packet arriving near the expected slot may already own it. A
    // one-period interval or a confirmed rate change cannot prove a loss.
    if (previous >= 0 && next < times.length) {
      const gap = shiftRecordingTime(times[next], -times[previous]);

      if (beforePeriod !== undefined && !atLeastGuardedGap(gap, beforePeriod) || afterPeriod !== undefined && !atLeastGuardedGap(gap, afterPeriod)) continue;
    }

    if (expectedPosition(packet.time, times[previous], beforePeriod) || expectedPosition(packet.time, times[next], afterPeriod)) omitted.push(packet.time);
  }
}

/** Explicit invalid readings and missing-only positions interrupt cadence
 * inference, while complementary missing fields cannot erase a valid reading. */
export function suuntoPacketOmissions(sections: readonly SuuntoPacket[][], target: string, recording: PacketRecording): NativeTimingEvidence['omittedMeasurements'] {
  const observed = new Set(recording.times), valid = new Set<number>(), invalid = new Set<number>(), omitted: number[] = [];

  for (const [index, time] of recording.times.entries()) {
    if (recording.invalid[index]) invalid.add(time);
    else if (recording.values[index] !== null) valid.add(time);
  }

  for (const section of sections) {
    let first = 0;

    for (let index = 0; index < section.length; index++) {
      const packet = section[index];

      if (!observed.has(packet.time) || valid.has(packet.time) && !invalid.has(packet.time)) continue;

      collectOmissions(section.slice(first, index), target, observed, omitted);
      first = index + 1;
    }

    collectOmissions(first === 0 ? section : section.slice(first), target, observed, omitted);
  }

  return omittedMeasurements(omitted, recording.times);
}
