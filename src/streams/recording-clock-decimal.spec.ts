import {
  decimalNumber, exactDecimal, exactRecordingDifference, millisecondsFromSeconds,
  recordingTimeDifference, secondsFromMilliseconds, shiftRecordingTime
} from './recording-clock';

const decimalCases = [
  { value: 0, coefficient: '0', scale: 0 },
  { value: -0, coefficient: '0', scale: 0 },
  { value: Number.MAX_SAFE_INTEGER, coefficient: '9007199254740991', scale: 0 },
  { value: -Number.MAX_SAFE_INTEGER, coefficient: '-9007199254740991', scale: 0 },
  { value: 1_000_000_000_000_000_100, coefficient: '1000000000000000100', scale: 0 },
  { value: -0.125, coefficient: '-125', scale: 3 },
  { value: 0.00000125, coefficient: '125', scale: 8 },
  { value: 1e-6, coefficient: '1', scale: 6 },
  { value: 1e-7, coefficient: '1', scale: 7 },
  { value: -1.25e-7, coefficient: '-125', scale: 9 },
  { value: 1e20, coefficient: '100000000000000000000', scale: 0 },
  { value: 1e21, coefficient: '1', scale: -21 },
  { value: -1.25e21, coefficient: '-125', scale: -19 },
  { value: 1.0000000000000001e21, coefficient: '10000000000000001', scale: -5 },
  { value: Number.EPSILON, coefficient: '2220446049250313', scale: 31 },
  { value: Number.MIN_VALUE, coefficient: '5', scale: 324 },
  { value: -Number.MIN_VALUE, coefficient: '-5', scale: 324 },
  { value: Number.MAX_VALUE, coefficient: '17976931348623157', scale: -292 },
  { value: -Number.MAX_VALUE, coefficient: '-17976931348623157', scale: -292 }
];

it.each(decimalCases)('converts the represented Number $value to its exact decimal coefficient and scale', ({ value, coefficient, scale }) => {
  const decimal = exactDecimal(value);

  expect(decimal).toEqual({ coefficient: BigInt(coefficient), scale });
  expect(decimalNumber(decimal)).toBe(value === 0 ? 0 : value);
});

it.each([NaN, Infinity, -Infinity])('preserves the error for a nonfinite exact decimal %s', value => {
  expect(() => exactDecimal(value)).toThrow(SyntaxError);
});

it('retains decimal differences across fractional, exponential and unsafe-integer operands', () => {
  expect(recordingTimeDifference(0.1, 0.3)).toBe(0.2);
  expect(recordingTimeDifference(1e-7, 3e-7)).toBe(2e-7);
  expect(recordingTimeDifference(-1e-300, 1e-300)).toBe(2e-300);
  expect(recordingTimeDifference(1e21, 1.0000000000000001e21)).toBe(100_000);
  expect(recordingTimeDifference(Number.MAX_VALUE, Number.MIN_VALUE)).toBe(-Number.MAX_VALUE);
  expect(exactRecordingDifference(1.25e-7, 4e-7)).toEqual({ coefficient: BigInt(275), scale: 9 });
  expect(exactRecordingDifference(1e21, 1.0000000000000001e21)).toEqual({ coefficient: BigInt(1), scale: -5 });
  expect(exactRecordingDifference(-Number.MIN_VALUE, Number.MIN_VALUE)).toEqual({ coefficient: BigInt(10), scale: 324 });
});

it('preserves adjacent representable positions across decimal shifts and cancellation', () => {
  const adjacent = [0.9999999999999999, 1, 1.0000000000000002];

  for (const value of adjacent) {
    expect(shiftRecordingTime(value, -0.9)).toBe(0.1 + (value - 1));
    expect(shiftRecordingTime(-value, 0.9)).toBe(-0.1 - (value - 1));
    expect(shiftRecordingTime(value, -value)).toBe(0);
  }

  expect(shiftRecordingTime(1.25e-7, 2.5e-7)).toBe(3.75e-7);
  expect(shiftRecordingTime(-0, -0)).toBe(-0);
  expect(shiftRecordingTime(0, -0)).toBe(0);
});

it('keeps one-rounding unit conversions and signed underflow behavior', () => {
  expect(secondsFromMilliseconds(1.25e-7)).toBe(1.25e-10);
  expect(millisecondsFromSeconds(1.25e-7)).toBe(0.000125);
  expect(secondsFromMilliseconds(Number.MIN_VALUE)).toBe(0);
  expect(secondsFromMilliseconds(-Number.MIN_VALUE)).toBe(-0);
  expect(millisecondsFromSeconds(Number.MIN_VALUE)).toBe(5e-321);
  expect(millisecondsFromSeconds(-Number.MIN_VALUE)).toBe(-5e-321);
  expect(secondsFromMilliseconds(-0)).toBe(-0);
  expect(millisecondsFromSeconds(-0)).toBe(-0);
});
