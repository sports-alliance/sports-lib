/** Return the nearest binary64 value of a nonnegative rational. The fast path
 * divides exact safe integers. Larger ratios round the integer significand
 * once, so separate conversions cannot manufacture a different curve value. */
export function exactRatioAsNumber(numerator: bigint, denominator: bigint): number {
  const zero = BigInt(0), one = BigInt(1), two = BigInt(2), safe = BigInt(Number.MAX_SAFE_INTEGER);

  if (numerator < zero || denominator <= zero) throw new RangeError('Expected a nonnegative ratio with a positive denominator');

  if (numerator <= safe && denominator <= safe) return Number(numerator) / Number(denominator);

  if (numerator === zero) return 0;
  const lengthDifference = numerator.toString(2).length - denominator.toString(2).length;
  const below = lengthDifference >= 0 ? numerator < denominator << BigInt(lengthDifference) : numerator << BigInt(-lengthDifference) < denominator;
  const exponent = below ? lengthDifference - 1 : lengthDifference;

  if (exponent > 1023) return Infinity;
  const shift = Math.min(1074, 52 - exponent);
  const left = shift >= 0 ? numerator << BigInt(shift) : numerator;
  const right = shift < 0 ? denominator << BigInt(-shift) : denominator;
  let significand = left / right;
  const remainder = left % right * two;

  if (remainder > right || remainder === right && significand % two !== zero) significand += one;

  return Number(significand) * 2 ** -shift;
}

/** Reduce positive rational denominators without multiplying common factors. */
export function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left < BigInt(0) ? -left : left, b = right < BigInt(0) ? -right : right;

  while (b !== BigInt(0)) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }

  return a;
}
