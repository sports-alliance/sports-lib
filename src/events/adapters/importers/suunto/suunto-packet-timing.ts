import { compareProducts, shiftRecordingTime } from '../../../../streams/recording-clock';
import type { NativeTimingEvidence } from '../../../../streams/native-stream';
import { adjacentPeriod, atLeastGuardedGap, initialPeriod, periodCount } from '../../../utilities/native-continuity';
import { omittedMeasurements } from '../omitted-measurement-times';
import type { SuuntoJSONRecord } from './suunto-source-values';

export interface SuuntoPacketRow {
  time: number;
  sample: SuuntoJSONRecord;
  eligible: boolean;
}

const present = (sample: SuuntoJSONRecord, field: string) => Object.prototype.hasOwnProperty.call(sample, field);

/** An actual timer interruption prevents one section from assigning the
 * cadence or packet membership of another. */
export function suuntoPacketSections(rows: SuuntoPacketRow[], breaks?: NativeTimingEvidence['discontinuities']): SuuntoPacketRow[][] {
  rows.sort((a, b) => a.time - b.time);

  if (!breaks?.length) return [rows];
  const boundaries = [...new Set(breaks.flatMap(range => [range.start, range.end]))].sort((a, b) => a - b);
  const sections: SuuntoPacketRow[][] = [];
  let section: SuuntoPacketRow[] = [], boundary = 0;

  for (const row of rows) {
    if (boundary < boundaries.length && row.time >= boundaries[boundary]) {
      if (section.length) sections.push(section);
      section = [];

      while (boundary < boundaries.length && row.time >= boundaries[boundary]) boundary++;
    }

    section.push(row);
  }

  if (section.length) sections.push(section);

  return sections;
}

/** Repeated companion fields in actual packets establish membership even
 * when a slower apparent target cadence could also represent systematic loss. */
function sharedPacket(row: SuuntoPacketRow, fields: readonly ReadonlySet<string>[], previous: number): boolean {
  if (fields.length < 2) return false;
  const first = Math.max(0, Math.min(previous - 1, fields.length - 3));
  const nearby = fields.slice(first, first + 3);
  const shared = [...nearby[0]].filter(field => nearby.every(packet => packet.has(field)));

  return !!shared.length && shared.every(field => present(row.sample, field));
}

function expectedPosition(time: number, anchor: number, period: number | undefined): boolean {
  if (period === undefined) return false;
  const elapsed = Math.abs(shiftRecordingTime(time, -anchor));
  const steps = periodCount(elapsed, period);

  return steps > 0 && compareProducts(elapsed, 1, period, steps) === 0;
}

/** Resolve omitted fields from their actual source packets and independent
 * local clock context, keeping inconclusive sparse contexts conservative. */
export function suuntoPacketOmissions(sections: readonly SuuntoPacketRow[][], target: string, observations: readonly number[],
  measurements: ReadonlyMap<string, unknown>): NativeTimingEvidence['omittedMeasurements'] {
  const omitted: number[] = [];

  for (const section of sections) {
    const packets = new Map<number, Set<string>>();

    for (const row of section) if (present(row.sample, target) && !packets.has(row.time)) packets.set(row.time, new Set());

    // Complementary same-time fields share the supplied observation, but
    // only repeated local co-occurrence can establish common opportunities.
    for (const row of section) {
      const companions = packets.get(row.time);

      if (!companions) continue;

      for (const field of Object.keys(row.sample)) if (field !== target && measurements.has(field)) companions.add(field);
    }

    const times = [...packets.keys()];
    const fields = [...packets.values()];
    let next = 0, priorIndex: number | undefined;
    let beforePeriod: number | undefined, afterPeriod: number | undefined;

    for (const row of section) {
      if (!row.eligible || packets.has(row.time)) continue;

      while (next < times.length && times[next] < row.time) next++;
      const previous = next - 1;

      if (sharedPacket(row, fields, previous)) {
        omitted.push(row.time);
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
        omitted.push(row.time);
        continue;
      }

      // A packet arriving near the expected slot may already own it. A
      // one-period interval or a confirmed rate change cannot prove a loss.
      if (previous >= 0 && next < times.length) {
        const gap = shiftRecordingTime(times[next], -times[previous]);

        if (beforePeriod !== undefined && !atLeastGuardedGap(gap, beforePeriod) || afterPeriod !== undefined && !atLeastGuardedGap(gap, afterPeriod)) continue;
      }

      if (expectedPosition(row.time, times[previous], beforePeriod) || expectedPosition(row.time, times[next], afterPeriod)) omitted.push(row.time);
    }
  }

  return omittedMeasurements(omitted, observations);
}
