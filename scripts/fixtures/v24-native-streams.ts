import { strict as assert } from 'node:assert';
import { DataPower, Stream } from '@sports-alliance/sports-lib';
import { DataPower as MetricsPower, Stream as MetricsStream } from '@sports-alliance/sports-lib/metrics';

const power = Stream.fromSamples(DataPower.type, [
  { time: 100.125, value: 200 },
  { time: 400, value: 180 },
  { time: 850, value: 0 },
  { time: 2100, value: null },
  { time: 2600, value: 122 }
]);

const samples = power.getSamples();
const chart = power.getData();
const buckets = power.getData({ resolution: 1000, aggregation: 'last', fill: 'none' });

assert.deepEqual(
  samples.map(({ time, value, validity }) => [time, value, validity]),
  [
    [100.125, 200, 'valid'],
    [400, 180, 'valid'],
    [850, 0, 'valid'],
    [2100, null, 'missing'],
    [2600, 122, 'valid']
  ]
);

assert.deepEqual(chart, [180, 0, null, 122]);

assert.deepEqual(buckets, [0, null, 122]);

assert.deepEqual(power.getData({ resolution: 500, aggregation: 'last', fill: 'none' }), [
  180,
  0,
  null,
  null,
  null,
  122
]);

assert.equal(Reflect.set(chart, 0, 500), false);

assert.equal(Reflect.set(buckets, 0, 500), false);

assert.deepEqual(power.getSamples(), samples);

assert.equal(MetricsStream, Stream);

assert.equal(MetricsPower, DataPower);
