---
title: What's new in v24
summary: Preserve original measurements and choose how to display them.
---

# What's new in v24

## Keep original timestamps and draw a one-second chart

FIT, GPX, TCX, Suunto DeviceLog JSON and Suunto SML activity imports can retain native measurements at their original
available precision. A stream can contain multiple observations in one second. Existing chart reads continue to use
the nearest-second compatibility grid.

This synthetic power example uses activity-relative milliseconds and watts.

```ts
import { DataPower, Stream } from '@sports-alliance/sports-lib';

const power = Stream.fromSamples(DataPower.type, [
  { time: 100.125, value: 200 },
  { time: 400, value: 180 },
  { time: 850, value: 0 },
  { time: 2100, value: null },
  { time: 2600, value: 122 }
]);

const samples = power.getSamples(); // All five original observations
const chart = power.getData(); // [180, 0, null, 122]
const buckets = power.getData({ resolution: 1000, aggregation: 'last', fill: 'none' }); // [0, null, 122]
```

The five observations remain available through `samples`, including their timestamps, stable IDs, validity and origin.

| Original elapsed time (ms) | 100.125 | 400 | 850 | 2,100 | 2,600 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Power (W) | 200 | 180 | 0 | null | 122 |
| Validity | valid | valid | valid | missing | valid |

| Elapsed time (ms) | 0 | 1,000 | 2,000 | 3,000 |
| --- | ---: | ---: | ---: | ---: |
| Nearest-second chart (W) | 180 | 0 | null | 122 |
| Last value per 1-second bucket (W) | 0 | null | 122 | — |

The compatibility grid places the 850 ms zero at the nearest second, 1,000 ms. The explicit view selects the last valid
reading in each half-open bucket aligned to elapsed zero. That puts zero in `[0, 1000)`, leaves `[1000, 2000)` empty,
and selects 122 W in `[2000, 3000)`. The bucket view has three entries. A genuine zero is distinct from a missing
measurement, and the original null at 2,100 ms remains available in the original sample list.

A 500 ms view of the same original observations is `[180, 0, null, null, null, 122]`. Call
`power.getData({ resolution: 500, aggregation: 'last', fill: 'none' })` to obtain it. Both unfiltered chart grids and
custom views are read-only. Changing the view leaves the original measurements intact.

See the [Stream API](https://sports-alliance.github.io/sports-lib/classes/API.Stream.html), the
[native stream guide](native-streams.md#compatibility-and-custom-views) for sampling options and
[read ownership and migration](native-streams.md#read-ownership-and-migration) for identity-based editing.

For further details on how original observations affect calculations and persistence, see
[power coverage and observed work](metrics-and-calculations.md#power-coverage-and-observed-work) and
[native JSON round trips](exporting.md#native-json-round-trips).
