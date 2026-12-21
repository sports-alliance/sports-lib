/** Source rows without a selected field provide missing-measurement evidence.
 * Equal-time complementary rows still belong to the supplied observation. */
export function omittedMeasurementTimes(rows: readonly number[], observations?: readonly number[]): number[] | undefined {
  if (!observations?.length || rows === observations || rows.length === observations.length && rows.every((time, index) => time === observations[index])) return undefined;
  const supplied = new Set(observations);
  const omitted = Array.from(new Set(rows.filter(time => !supplied.has(time)))).sort((left, right) => left - right);

  return omitted.length ? omitted : undefined;
}
