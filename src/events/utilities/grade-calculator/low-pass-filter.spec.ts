import { LowPassFilter } from './low-pass-filter';
import { LowPassStreamFilter } from '../../../streams/low-pass.stream.filter';

it.each([
  { values: [0, 2, 4, 0], expected: [0, 1, 2.5, 1.25] },
  { values: [null, 0, 1, null, 9], expected: [null, 0, 0.5, null, 4.75] },
  { values: [0, null, -1, null, -3], expected: [0, null, -0.5, null, -1.75] },
  { values: [null, null], expected: [null, null] },
  { values: [NaN, 0, Infinity, 4], expected: [NaN, 0, Infinity, 2] }
])('smooths finite values with a genuine initial zero and preserves gaps ($values)', ({ values, expected }) => {
  expect(new LowPassFilter().smoothArray(values.slice())).toEqual(expected);
});

it('keeps the stream filter coefficient when its first measured value is zero', () => {
  expect(new LowPassStreamFilter().filterData([0, 10, 4])).toEqual([0, 2, 2.4]);
});
