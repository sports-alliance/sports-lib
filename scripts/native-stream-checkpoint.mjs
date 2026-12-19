// Run on a built checkout, using the same Node runtime and fixture selection at each checkpoint.
// Capture files contain recording-level digests and values. Keep them outside version control.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const repository = path.resolve(import.meta.dirname, '..');
const root = path.resolve(process.env.SPORTSLIB_CAPTURE_ROOT ?? repository);
const require = createRequire(path.join(root, 'package.json'));
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
const revision = process.env.SPORTSLIB_CAPTURE_REVISION ?? git('rev-parse', 'HEAD');

if (root !== repository) assert.ok(process.env.SPORTSLIB_CAPTURE_REVISION, 'Specify the archived reference revision');

// JSON normally aliases nonfinite values, holes and explicit undefined to null in arrays.
// This digest encodes those states individually before comparing compatibility evidence.
const digest = value =>
  createHash('sha256')
    .update(
      Buffer.isBuffer(value)
        ? value
        : (JSON.stringify(value, function (key, item) {
            if (item === undefined)
              return { checkpointState: Array.isArray(this) && !Object.hasOwn(this, key) ? 'hole' : 'undefined' };

            if (Number.isNaN(item)) return { checkpointState: 'NaN' };

            if (item === Infinity) return { checkpointState: '+Infinity' };

            if (item === -Infinity) return { checkpointState: '-Infinity' };

            if (Object.is(item, -0)) return { checkpointState: '-0' };

            return item;
          }) ?? 'undefined')
    )
    .digest('hex');

const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));

const write = async (file, value) => {
  const output = path.resolve(file);
  assert.ok(
    !output.startsWith(repository + path.sep) && output !== repository,
    'Keep recording-level captures outside the checkout'
  );
  await fs.writeFile(output, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await fs.chmod(output, 0o600);
};

const summarize = samples => {
  const sorted = samples.slice().sort((a, b) => a - b);

  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1), samples };
};

const elapsed = start => performance.now() - start;

function readIndexedChart(streams, repetitions) {
  let checksum = 0;

  for (let repeat = 0; repeat < repetitions; repeat++) {
    for (const stream of streams) {
      const data = stream.getData();
      checksum += data.length + (data[repeat % data.length] ?? 0);
    }
  }

  return checksum;
}

function retrieveChart(streams, repetitions) {
  let checksum = 0;

  for (let repeat = 0; repeat < repetitions; repeat++) {
    for (const stream of streams) checksum += stream.getData().length;
  }

  return checksum;
}

function scanArrays(arrays, repetitions) {
  let sum = 0,
    count = 0;

  for (let repeat = 0; repeat < repetitions; repeat++) {
    for (const data of arrays) {
      for (let index = 0; index < data.length; index++) {
        const value = data[index];

        if (Number.isFinite(value)) sum += value;
        count++;
      }
    }
  }

  return { sum, count };
}

function scanStreams(streams, repetitions) {
  let sum = 0,
    count = 0;

  for (let repeat = 0; repeat < repetitions; repeat++) {
    for (const stream of streams) {
      const data = stream.getData();

      for (let index = 0; index < data.length; index++) {
        const value = data[index];

        if (Number.isFinite(value)) sum += value;
        count++;
      }
    }
  }

  return { sum, count };
}

function scanActivityStreams(activities, repetitions) {
  let sum = 0,
    count = 0;

  for (let repeat = 0; repeat < repetitions; repeat++) {
    for (const activity of activities) {
      for (const stream of activity.getAllStreams()) {
        const data = activity.getStreamData(stream.type);

        for (let index = 0; index < data.length; index++) {
          const value = data[index];

          if (Number.isFinite(value)) sum += value;
          count++;
        }
      }
    }
  }

  return { sum, count };
}

function verifyChartViews(activities, signatures) {
  const actual = activities.flatMap(activity =>
    activity.getAllStreams().map(stream => {
      const data = stream.getData();
      const fromActivity = activity.getStreamData(stream.type);
      assert.equal(digest(data), digest(fromActivity), 'Activity compatibility read differs from stream');

      return [stream.type, data.length, digest(data)];
    })
  );

  assert.deepEqual(actual, signatures, 'Repeated public values or lengths changed');
}

function heapAndBuffers() {
  const memory = process.memoryUsage();

  return memory.heapUsed + memory.arrayBuffers;
}

// A separate stack frame per round ensures previous native buffers and cached views
// have no live local references when the next baseline heap is measured.
function measureNativeRound(Stream, samples, irregular) {
  global.gc();
  global.gc();
  const before = heapAndBuffers();
  const start = performance.now();
  let stream = Stream.fromSamples('Power', samples);
  globalThis.sportsLibCheckpointStream = stream;
  const storageMs = elapsed(start);
  const allocationBytes = heapAndBuffers() - before;
  global.gc();
  const retainedBytes = heapAndBuffers() - before;
  let checksum = 0;
  const iterationStart = performance.now();
  stream.forEachSample(value => {
    checksum += value ?? 0;
  });
  const iterationMs = elapsed(iterationStart);
  const coldStart = performance.now();
  stream.getData();
  const coldMs = elapsed(coldStart);
  const customStart = performance.now();

  for (let resolution = 100; resolution <= 1000; resolution += 50) stream.getData({ resolution });
  const customMs = elapsed(customStart);
  const peakObservedBytes = Math.max(allocationBytes, heapAndBuffers() - before);
  global.gc();
  const retainedWithViews = heapAndBuffers() - before;
  assert.equal(stream.getNativeSampling().kind, irregular ? 'irregular' : 'regular');
  delete globalThis.sportsLibCheckpointStream;
  stream = null;

  return { storageMs, retainedBytes, iterationMs, coldMs, customMs, retainedWithViews, peakObservedBytes, checksum };
}

async function benchmarkStandard(rounds) {
  // Benchmark fixed, existing FIT fixtures in warm processes. Retain all events in each round.
  const { SportsLib, ActivityParsingOptions } = require('./lib/cjs/index.js');
  const full = new ActivityParsingOptions();
  const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate', 'Power'] } });

  const standard = await Promise.all(
    ['road-with-power.fit', 'garmin.fit', 'file-with-zones.fit'].map(name =>
      fs.readFile(path.join(root, 'samples/fit', name))
    )
  );

  const performanceResults = {};

  for (const [label, options] of [
    ['full', full],
    ['selective', selected]
  ]) {
    const time = [],
      retained = [],
      peak = [],
      chart = [],
      retrieval = [],
      allocation = [],
      scans = [],
      activityScans = [],
      prefetchedScans = [];

    let modeSignature;

    for (let round = 0; round < rounds + 2; round++) {
      global.gc();
      global.gc();
      const before = heapAndBuffers();
      const start = performance.now();
      const events = [];

      for (const input of standard) events.push(await SportsLib.importFromFit(input, options));
      const importMs = elapsed(start);
      const importPeak = heapAndBuffers() - before;
      global.gc();
      const importBytes = heapAndBuffers() - before;
      const activities = events.flatMap(event => event.getActivities());
      const streams = activities.flatMap(activity => activity.getAllStreams());
      const views = streams.map(stream => stream.getData());
      const signatures = streams.map((stream, index) => [stream.type, views[index].length, digest(views[index])]);

      if (modeSignature)
        assert.equal(digest(signatures), modeSignature, 'Different standard fixture views between rounds');
      else modeSignature = digest(signatures);
      verifyChartViews(activities, signatures);
      readIndexedChart(streams, 10000);
      retrieveChart(streams, 10000);
      const chartStart = performance.now();
      const indexedChecksum = readIndexedChart(streams, 20000);
      const chartMs = elapsed(chartStart);
      const retrievalStart = performance.now();
      const lengths = retrieveChart(streams, 20000);
      const retrievalMs = elapsed(retrievalStart);
      // Additional scan workloads, independently measured from the indexed budget.
      scanStreams(streams, 1);
      scanActivityStreams(activities, 1);
      scanArrays(views, 1);
      const scanStart = performance.now();
      const scanned = scanStreams(streams, 3);
      const scanMs = elapsed(scanStart);
      const activityStart = performance.now();
      const activityScanned = scanActivityStreams(activities, 3);
      const activityMs = elapsed(activityStart);
      const prefetchedStart = performance.now();
      const prefetched = scanArrays(views, 3);
      const prefetchedMs = elapsed(prefetchedStart);
      const peakBytes = Math.max(importPeak, heapAndBuffers() - before);
      const expectedLength = views.reduce((sum, view) => sum + view.length, 0);
      assert.equal(lengths, 20000 * expectedLength);
      assert.equal(scanned.count, 3 * expectedLength);
      assert.deepEqual(scanned, prefetched);
      assert.deepEqual(activityScanned, prefetched);
      assert.ok(Number.isFinite(scanned.sum));
      // The unchanged indexed loop may sum to Infinity. Full digests and finite scan checks
      // independently verify repeated public values, all special numbers, and lengths.
      assert.ok(
        Object.is(indexedChecksum, readIndexedChart(streams, 20000)),
        'Indexed reads changed between repeated passes'
      );
      verifyChartViews(activities, signatures);
      events.length = streams.length = activities.length = views.length = 0;

      if (round >= 2) {
        time.push(importMs);
        retained.push(importBytes);
        peak.push(peakBytes);
        chart.push(chartMs);
        retrieval.push(retrievalMs);
        allocation.push(Math.max(0, importPeak - importBytes));
        scans.push(scanMs);
        activityScans.push(activityMs);
        prefetchedScans.push(prefetchedMs);
      }
    }

    performanceResults[label] = {
      importMs: summarize(time),
      retainedBytes: summarize(retained),
      observedHeapBytesWithViews: summarize(peak),
      cachedChartMs: summarize(chart),
      cachedRetrievalMs: summarize(retrieval),
      transientImportBytes: summarize(allocation),
      fullArrayScanMs: summarize(scans),
      activityScanMs: summarize(activityScans),
      prefetchedScanMs: summarize(prefetchedScans),
      viewSignature: modeSignature
    };
  }

  return performanceResults;
}

function legacyActivityFixture() {
  const leg = (offset, streams) => ({
    name: null,
    startDate: offset,
    endDate: offset + 3000,
    type: 'Cycling',
    powerMeter: true,
    trainer: false,
    stats: {},
    streams,
    laps: [],
    creator: { name: 'Synthetic', devices: [] },
    intensityZones: [],
    events: []
  });

  return Buffer.from(
    JSON.stringify({
      name: 'Synthetic legacy event',
      startDate: 0,
      endDate: 6000,
      srcFileType: 'fit',
      description: null,
      isMerge: true,
      privacy: 0,
      powerCurve: null,
      stats: {},
      activities: [
        leg(0, [
          { type: 'Power', data: [0, null, 200, 300] },
          { type: 'Heart Rate', data: [120, null, 125, 130] }
        ]),
        leg(3000, { Power: [150, 0, null, 100], 'Heart Rate': [140, 142, null, 145] })
      ]
    })
  );
}

function legIdentity(activity) {
  return digest([activity.type, +activity.startDate, +activity.endDate]);
}

async function capture(output, rounds, externalCorpus) {
  assert.ok(global.gc, 'Use node --expose-gc');
  assert.ok(Number.isInteger(rounds) && rounds >= 5, 'At least five rounds required');
  const lib = require('./lib/cjs/index.js');
  const { DOMParser } = require('@xmldom/xmldom');
  const { SportsLib, ActivityParsingOptions, ActivityUtilities, Stream, EventImporterSuuntoSML } = lib;
  const selectedTypes = new Set(['Heart Rate', 'Power']);

  const tracked = git('ls-tree', '-r', '--name-only', revision, 'samples')
    .split('\n')
    .filter(file => /samples\/(fit|gpx|tcx|suunto)\//.test(file) && /\.(fit|gpx|tcx|sml|json)$/i.test(file));

  const files = tracked.map(file => path.join(root, file));

  if (externalCorpus) {
    const names = await fs.readdir(externalCorpus, { recursive: true });
    files.push(
      ...names
        .filter(name => /\.(fit|gpx|tcx|sml|json)$/i.test(name))
        .sort()
        .map(name => path.join(externalCorpus, name))
    );
  }

  const importFile = (type, buffer, options) => {
    if (type === 'fit') return SportsLib.importFromFit(buffer, options);
    const content = buffer.toString('utf8');

    if (type === 'gpx') return SportsLib.importFromGPX(content, DOMParser, options);

    if (type === 'tcx') return SportsLib.importFromTCX(new DOMParser().parseFromString(content, 'text/xml'), options);

    if (type === 'sml') return EventImporterSuuntoSML.getFromXML(content, options);
    const json = JSON.parse(content);

    return json.DeviceLog ? SportsLib.importFromSuunto(content, options) : SportsLib.importFromJSON(json);
  };

  const streamMap = activity =>
    Object.fromEntries(activity.getAllStreams().map(stream => [stream.type, digest(stream.toJSON())]));

  const reportActivity = activity => {
    const json = activity.toJSON();

    return {
      legIdentity: legIdentity(activity),
      type: activity.type,
      duration: +activity.endDate - +activity.startDate,
      stats: json.stats,
      laps: json.laps.map(lap => ({ type: lap.type, stats: lap.stats })),
      curve: json.powerCurve,
      streams: streamMap(activity),
      time: digest(activity.generateTimeStream().getData()),
      scoring: ActivityUtilities.getTrainingStressScoreEvaluations(activity)
    };
  };

  const records = [];

  const log = console.log,
    warn = console.warn,
    error = console.error;

  // Importer diagnostics can include source paths. Capture only error classes.
  console.log = console.warn = console.error = () => {};

  try {
    for (const file of [...files, 'synthetic-legacy.json']) {
      const type = path.extname(file).slice(1).toLowerCase();
      const synthetic = file === 'synthetic-legacy.json';

      const entry = {
        type,
        cohort: synthetic ? 'synthetic-legacy' : records.length < tracked.length ? 'existing' : 'external'
      };

      try {
        const bytes = synthetic ? legacyActivityFixture() : await fs.readFile(file);
        entry.input = digest(bytes);
        const event = await importFile(type, bytes, new ActivityParsingOptions());
        const json = event.toJSON();
        entry.full = {
          stats: json.stats,
          curve: json.powerCurve,
          activities: event.getActivities().map(reportActivity)
        };
        entry.fullDigest = digest(entry.full);
        entry.scoringDigests = entry.full.activities.map(activity => digest(activity.scoring));
        entry.activityCount = entry.full.activities.length;
        entry.summaryOnly = entry.activityCount === 0;

        if (type === 'json' && !JSON.parse(bytes.toString()).DeviceLog)
          entry.legacyActivityJson = entry.activityCount > 0;
        entry.serializedBytes = Buffer.byteLength(JSON.stringify(json));
        const restored = await SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
        entry.roundTrip = digest(
          restored.getActivities().map(activity => [legIdentity(activity), streamMap(activity)])
        );

        if (synthetic) {
          assert.equal(entry.activityCount, 2);
          assert.deepEqual(
            restored.getActivities().map(legIdentity),
            entry.full.activities.map(activity => activity.legIdentity)
          );
          assert.deepEqual(
            restored.getActivities().map(streamMap),
            entry.full.activities.map(activity => activity.streams)
          );
        }

        if (type !== 'json' || JSON.parse(bytes.toString()).DeviceLog) {
          try {
            const selective = await importFile(
              type,
              bytes,
              new ActivityParsingOptions({ streams: { includeTypes: [...selectedTypes] } })
            );

            const selectedActivities = selective.getActivities();
            entry.selective = selectedActivities.map(streamMap);
            const fullActivities = entry.full.activities;

            const expected = fullActivities.map(activity =>
              Object.fromEntries(Object.entries(activity.streams).filter(([key]) => selectedTypes.has(key)))
            );

            entry.selectiveRequestedCount = expected.reduce((sum, streams) => sum + Object.keys(streams).length, 0);
            entry.selectiveLegsMatch =
              digest(selectedActivities.map(legIdentity)) ===
              digest(fullActivities.map(activity => activity.legIdentity));
            entry.selectiveStreamSetsMatch =
              entry.selectiveLegsMatch &&
              expected.every(
                (streams, index) =>
                  digest(Object.keys(streams).sort()) === digest(Object.keys(entry.selective[index]).sort())
              );
            entry.selectiveMatches =
              entry.selectiveRequestedCount > 0 &&
              entry.selectiveStreamSetsMatch &&
              expected.every((streams, index) =>
                Object.entries(streams).every(([key, hash]) => entry.selective[index][key] === hash)
              );
          } catch (reason) {
            entry.selectiveError = reason?.constructor?.name ?? 'Unknown';
          }
        }
      } catch (reason) {
        entry.error = reason?.constructor?.name ?? 'Unknown';
      }

      records.push(entry);
    }
  } finally {
    console.log = log;
    console.warn = warn;
    console.error = error;
  }

  const legacy = records.find(record => record.cohort === 'synthetic-legacy');
  assert.ok(
    legacy?.legacyActivityJson && legacy.activityCount === 2 && !legacy.error,
    'Synthetic legacy activity JSON comparison failed'
  );
  const performanceResults = await benchmarkStandard(rounds);

  if (Stream.fromSamples) {
    performanceResults.native = [];

    for (const hz of [1, 4, 10, 20, 50, 100]) {
      const count = 3600 * hz;

      for (const irregular of [false, true]) {
        const samples = Array.from({ length: count }, (_, index) => ({
          time: (index * 1000) / hz + (irregular && index % 3 === 1 ? 0.125 : 0),
          value: index % 251
        }));

        const measurements = [];
        // Make reachability explicit across full GCs. Optimized local variables can be
        // treated as dead before the last lexical use, distorting retained-heap deltas.
        globalThis.sportsLibCheckpointInputs = samples;

        for (let round = 0; round < 4; round++) {
          const measurement = measureNativeRound(Stream, samples, irregular);

          if (round) measurements.push(measurement);
        }

        delete globalThis.sportsLibCheckpointStream;
        delete globalThis.sportsLibCheckpointInputs;

        const metrics = Object.fromEntries(
          Object.keys(measurements[0]).map(key => [key, summarize(measurements.map(run => run[key]))])
        );

        performanceResults.native.push({ hz, count, layout: irregular ? 'irregular' : 'regular', ...metrics });
      }
    }

    for (const hz of [10, 100]) {
      const count = 600 * hz;

      const samples = Array.from({ length: count }, (_, index) => ({
        time: (index * 1000) / hz + (index % 3 === 1 ? 0.125 : 0),
        value: index % 251,
        id: `sample-${index}`,
        evidence: {
          sourceId: 'synthetic',
          sensorId: 'sensor',
          segmentId: 1,
          acquisitionPosition: index,
          precisionMs: 0.125,
          interval: { direction: 'ending', durationMs: 1000 / hz }
        }
      }));

      globalThis.sportsLibCheckpointInputs = samples;
      const measurements = [];

      for (let round = 0; round < 4; round++) {
        const measurement = measureNativeRound(Stream, samples, true);

        if (round) measurements.push(measurement);
      }

      delete globalThis.sportsLibCheckpointInputs;

      const metrics = Object.fromEntries(
        Object.keys(measurements[0]).map(key => [key, summarize(measurements.map(run => run[key]))])
      );

      performanceResults.native.push({ hz, count, layout: 'irregular with evidence', ...metrics });
    }
  }

  await write(output, {
    revision,
    version: require('./package.json').version,
    environment: {
      node: process.version,
      os: os.platform(),
      arch: os.arch(),
      cpu: os.cpus()[0].model,
      rounds,
      lock: digest(JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8')))
    },
    records,
    processHighWaterRssKiB: process.resourceUsage().maxRSS,
    performance: performanceResults
  });
}

function compareRecords(reference, candidate) {
  assert.equal(reference.length, candidate.length, 'Corpus population changed');
  const totals = {};

  for (let i = 0; i < reference.length; i++) {
    const before = reference[i],
      after = candidate[i];

    assert.equal(before.input, after.input, 'Corpus input changed');
    const key = `${before.cohort}/${before.type}`;

    const result = (totals[key] ??= {
      inputs: 0,
      acceptedBefore: 0,
      acceptedAfter: 0,
      changedOutcomes: 0,
      substantiveBefore: 0,
      substantiveAfter: 0,
      summaryOnlyBefore: 0,
      summaryOnlyAfter: 0,
      legacyActivityJsonBefore: 0,
      legacyActivityJsonAfter: 0,
      selectiveEmptyBefore: 0,
      selectiveEmptyAfter: 0,
      selectiveLegSetMismatchBefore: 0,
      selectiveLegSetMismatchAfter: 0,
      selectiveStreamSetMismatchBefore: 0,
      selectiveStreamSetMismatchAfter: 0,
      changedFull: 0,
      changedSelective: 0,
      changedRoundTrip: 0,
      changedScoring: 0,
      comparableScores: 0,
      changedComparableScores: 0,
      maxAbsoluteScoreChange: 0,
      gainedScores: 0,
      lostScores: 0,
      changedMethods: 0,
      comparableNumericStats: 0,
      changedNumericStats: 0,
      changedMetrics: {},
      gainedNumericStats: 0,
      lostNumericStats: 0,
      maxAbsoluteStatChange: 0,
      selectiveMatchesBefore: 0,
      selectiveMatchesAfter: 0,
      sizeBefore: 0,
      sizeAfter: 0
    });

    result.inputs++;
    result.acceptedBefore += Number(!before.error);
    result.acceptedAfter += Number(!after.error);
    result.changedOutcomes += Number(before.error !== after.error);
    result.substantiveBefore += Number(!before.error && before.activityCount > 0);
    result.substantiveAfter += Number(!after.error && after.activityCount > 0);
    result.summaryOnlyBefore += Number(!before.error && before.summaryOnly);
    result.summaryOnlyAfter += Number(!after.error && after.summaryOnly);
    result.legacyActivityJsonBefore += Number(!before.error && Boolean(before.legacyActivityJson));
    result.legacyActivityJsonAfter += Number(!after.error && Boolean(after.legacyActivityJson));
    result.selectiveEmptyBefore += Number(Boolean(before.selective) && before.selectiveRequestedCount === 0);
    result.selectiveEmptyAfter += Number(Boolean(after.selective) && after.selectiveRequestedCount === 0);
    result.selectiveLegSetMismatchBefore += Number(before.selectiveLegsMatch === false);
    result.selectiveLegSetMismatchAfter += Number(after.selectiveLegsMatch === false);
    result.selectiveStreamSetMismatchBefore += Number(before.selectiveStreamSetsMatch === false);
    result.selectiveStreamSetMismatchAfter += Number(after.selectiveStreamSetsMatch === false);
    result.changedFull += Number(
      (before.fullDigest ?? digest(before.full)) !== (after.fullDigest ?? digest(after.full))
    );
    result.changedSelective += Number(
      digest([before.selective, before.selectiveLegsMatch, before.selectiveStreamSetsMatch]) !==
        digest([after.selective, after.selectiveLegsMatch, after.selectiveStreamSetsMatch]) ||
        before.selectiveError !== after.selectiveError
    );
    result.changedRoundTrip += Number(before.roundTrip !== after.roundTrip);
    result.selectiveMatchesBefore += Number(!!before.selectiveMatches);
    result.selectiveMatchesAfter += Number(!!after.selectiveMatches);
    result.sizeBefore += before.serializedBytes ?? 0;
    result.sizeAfter += after.serializedBytes ?? 0;

    if (!before.full || !after.full) continue;
    const pairs = [[before.full.stats, after.full.stats]];

    for (let j = 0; j < Math.min(before.full.activities.length, after.full.activities.length); j++) {
      const old = before.full.activities[j],
        next = after.full.activities[j];

      pairs.push([old.stats, next.stats]);

      for (let k = 0; k < Math.min(old.laps.length, next.laps.length); k++)
        pairs.push([old.laps[k].stats, next.laps[k].stats]);
      result.changedScoring += Number(
        (before.scoringDigests?.[j] ?? digest(old.scoring)) !== (after.scoringDigests?.[j] ?? digest(next.scoring))
      );

      for (const mode of ['automatic', 'hr', 'met', 'swimPace', 'runningPace']) {
        const a = old.scoring?.[mode],
          b = next.scoring?.[mode];

        if (Number.isFinite(a?.score) && Number.isFinite(b?.score)) {
          result.comparableScores++;

          if (a.score !== b.score) {
            result.changedComparableScores++;
            result.maxAbsoluteScoreChange = Math.max(result.maxAbsoluteScoreChange, Math.abs(a.score - b.score));
          }
        }

        result.gainedScores += Number(a?.score == null && b?.score != null);
        result.lostScores += Number(a?.score != null && b?.score == null);
        result.changedMethods += Number(a?.method !== b?.method);
      }
    }

    for (const [old, next] of pairs) {
      for (const type of new Set([...Object.keys(old), ...Object.keys(next)])) {
        const a = old[type],
          b = next[type];

        if (Number.isFinite(a) && Number.isFinite(b)) {
          result.comparableNumericStats++;

          if (a === b) continue;
          result.changedNumericStats++;
          const metric = (result.changedMetrics[type] ??= { changed: 0, maxAbsoluteDifference: 0 });
          metric.changed++;
          metric.maxAbsoluteDifference = Math.max(metric.maxAbsoluteDifference, Math.abs(a - b));
          result.maxAbsoluteStatChange = Math.max(result.maxAbsoluteStatChange, Math.abs(a - b));
        } else if (Number.isFinite(a) && !Number.isFinite(b)) result.lostNumericStats++;
        else if (!Number.isFinite(a) && Number.isFinite(b)) result.gainedNumericStats++;
      }
    }
  }

  return totals;
}

async function compare(referenceFile, candidateFile, output, assessmentFile) {
  const reference = await read(referenceFile),
    candidate = await read(candidateFile);

  assert.equal(reference.environment.node, candidate.environment.node, 'Different Node runtime');
  assert.equal(reference.environment.lock, candidate.environment.lock, 'Different lockfile');
  assert.equal(reference.environment.rounds, candidate.environment.rounds, 'Different repetition count');
  const totals = compareRecords(reference.records, candidate.records);

  const lines = [
    assessmentFile ? (await fs.readFile(assessmentFile, 'utf8')).trimEnd() : '# Milestone comparison',
    '',
    '## Automated reference and candidate comparison',
    '',
    `Reference: \`${reference.revision}\` · Candidate: \`${candidate.revision}\``,
    '',
    '## Performance (post-corpus diagnostic; fixed alternating runs govern acceptance)',
    '',
    '| Workload | Reference median | Candidate median | Change | Budget | Result |',
    '|---|---:|---:|---:|---:|---|'
  ];

  for (const [field, budget] of [
    ['importMs', 10],
    ['retainedBytes', 15],
    ['cachedChartMs', 5],
    ['observedHeapBytesWithViews', Infinity],
    ['cachedRetrievalMs', Infinity],
    ['fullArrayScanMs', Infinity],
    ['activityScanMs', Infinity],
    ['prefetchedScanMs', Infinity],
    ['transientImportBytes', Infinity]
  ]) {
    for (const mode of ['full', 'selective']) {
      if (!reference.performance[mode][field] || !candidate.performance[mode][field]) continue;

      const a = reference.performance[mode][field].median,
        b = candidate.performance[mode][field].median;

      const change = (100 * (b - a)) / a;
      lines.push(
        `| ${mode} ${field} | ${a.toFixed(2)} | ${b.toFixed(2)} | ${change.toFixed(2)}% | ${mode === 'full' && Number.isFinite(budget) ? `${budget}%` : 'Report'} | Diagnostic |`
      );
    }
  }

  lines.push(
    '',
    '## Corpus comparisons',
    '',
    '| Cohort | Inputs | Accepted ref/candidate | Import outcome changes | Full changes | Selective changes | Round-trip changes | Scoring changes | Score gains/losses | Method changes |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|'
  );

  for (const [key, r] of Object.entries(totals))
    lines.push(
      `| ${key} | ${r.inputs} | ${r.acceptedBefore}/${r.acceptedAfter} | ${r.changedOutcomes} | ${r.changedFull} | ${r.changedSelective} | ${r.changedRoundTrip} | ${r.changedScoring} | ${r.gainedScores}/${r.lostScores} | ${r.changedMethods} |`
    );

  lines.push(
    '',
    '## Substantive coverage and selective verification',
    '',
    '| Cohort | Activity-bearing accepted ref/candidate | Empty summary ref/candidate | Actual legacy activity JSON ref/candidate | Selective with requested values matching ref/candidate | Empty requested sets ref/candidate | Leg set mismatches ref/candidate | Stream set mismatches ref/candidate |',
    '|---|---:|---:|---:|---:|---:|---:|---:|'
  );

  for (const [key, r] of Object.entries(totals)) {
    lines.push(
      `| ${key} | ${r.substantiveBefore}/${r.substantiveAfter} | ${r.summaryOnlyBefore}/${r.summaryOnlyAfter} | ${r.legacyActivityJsonBefore}/${r.legacyActivityJsonAfter} | ${r.selectiveMatchesBefore}/${r.selectiveMatchesAfter} | ${r.selectiveEmptyBefore}/${r.selectiveEmptyAfter} | ${r.selectiveLegSetMismatchBefore}/${r.selectiveLegSetMismatchAfter} | ${r.selectiveStreamSetMismatchBefore}/${r.selectiveStreamSetMismatchAfter} |`
    );
  }

  if (candidate.performance.native) {
    lines.push(
      '',
      '## Native storage workloads (candidate only)',
      '',
      '| Rate | Layout | Samples | Retained bytes | Bytes/sample | Iteration ms | Cold view ms | Retained with views bytes | Peak observed bytes |',
      '|---:|---|---:|---:|---:|---:|---:|---:|---:|'
    );

    for (const result of candidate.performance.native) {
      lines.push(
        `| ${result.hz} Hz | ${result.layout} | ${result.count} | ${result.retainedBytes.median} | ${(result.retainedBytes.median / result.count).toFixed(2)} | ${result.iterationMs.median.toFixed(2)} | ${result.coldMs.median.toFixed(2)} | ${result.retainedWithViews.median} | ${result.peakObservedBytes.median} |`
      );
    }
  }

  const detailsFile = path.join(path.dirname(output), `${path.basename(output, path.extname(output))}.details.json`);

  const details = {
    reference: reference.revision,
    candidate: candidate.revision,
    corpus: totals,
    referencePerformance: reference.performance,
    candidatePerformance: candidate.performance,
    environment: candidate.environment,
    referenceProcessHighWaterRssKiB: reference.processHighWaterRssKiB,
    candidateProcessHighWaterRssKiB: candidate.processHighWaterRssKiB
  };

  await fs.writeFile(detailsFile, JSON.stringify(details, null, 2) + '\n');
  lines.push(
    '',
    `Detailed aggregate measurements and repetitions: [${path.basename(detailsFile)}](${path.basename(detailsFile)}).`,
    ''
  );
  await fs.writeFile(output, lines.join('\n'));
}

async function controlMode(output, label) {
  const { SportsLib, ActivityParsingOptions } = require('./lib/cjs/index.js');
  const events = [];

  for (const name of ['road-with-power.fit', 'garmin.fit', 'file-with-zones.fit']) {
    events.push(
      await SportsLib.importFromFit(
        await fs.readFile(path.join(root, 'samples/fit', name)),
        new ActivityParsingOptions()
      )
    );
  }

  const streams = events.flatMap(event => event.getActivities().flatMap(activity => activity.getAllStreams()));
  const original = streams.map(stream => stream.getData());
  let views;

  switch (label) {
    case 'original':
      views = original;
      break;
    case 'plain':
      views = original.map(view => view.slice());
      break;
    case 'frozen':
      views = original.map(view => Object.freeze(view.slice()));
      break;
    case 'packed':
      views = original.map(view => Object.freeze(Array.from(view)));
      break;
    case 'packed-push':
      views = original.map(view => {
        const copy = [];

        for (let index = 0; index < view.length; index++) {
          if (Object.hasOwn(view, index)) copy.push(view[index]);
          else copy.length++;
        }

        return Object.freeze(copy);
      });
      break;
    case 'uniform-holey':
      views = original.map(view => {
        const copy = new Array(view.length);

        for (let index = 0; index < view.length; index++) {
          if (Object.hasOwn(view, index)) copy[index] = view[index];
        }

        return Object.freeze(copy);
      });
      break;
    case 'proxy':
      views = original.map(
        view =>
          new Proxy(view.slice(), {
            set: () => false,
            deleteProperty: () => false,
            defineProperty: () => false,
            setPrototypeOf: () => false,
            preventExtensions: () => false
          })
      );
      break;
    case 'descriptors':
      views = original.map(view => {
        const copy = view.slice();

        for (const key of Object.getOwnPropertyNames(copy))
          Object.defineProperty(copy, key, { writable: false, configurable: false });

        return Object.preventExtensions(copy);
      });
      break;
    default:
      throw new Error('Unknown array representation');
  }

  // Benchmark-only control copies. Each process warms a single array representation.
  const expected = views.map(view => digest(view));

  if (label !== 'plain') {
    for (const view of views) {
      const replacement = view[0] === 999 ? 998 : 999;
      assert.equal(Reflect.set(view, '0', replacement), false);

      if (Object.hasOwn(view, '0')) assert.equal(Reflect.deleteProperty(view, '0'), false);
      assert.equal(Reflect.defineProperty(view, '0', { value: replacement }), false);
      assert.equal(Reflect.set(view, 'length', view.length + 1), false);
    }
  }

  const wrappers = views.map(view => ({ getData: () => view }));
  readIndexedChart(wrappers, 10000);
  scanArrays(views, 1);

  const indexed = [],
    sequential = [];

  for (let round = 0; round < 7; round++) {
    let start = performance.now();
    readIndexedChart(wrappers, 20000);
    indexed.push(elapsed(start));
    start = performance.now();
    scanArrays(views, 3);
    sequential.push(elapsed(start));
    assert.deepEqual(
      views.map(view => digest(view)),
      expected
    );
  }

  await write(output, {
    label,
    revision,
    streams: streams.length,
    indexed: summarize(indexed),
    sequential: summarize(sequential),
    sameExactValues: digest(views) === digest(original)
  });
}

async function controls(output) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sports-lib-controls-'));
  const forward = ['original', 'plain', 'frozen', 'packed', 'packed-push', 'uniform-holey', 'proxy', 'descriptors'];
  const order = [...forward, ...forward.slice().reverse()];
  const runs = [];

  for (let index = 0; index < order.length; index++) {
    const file = path.join(directory, `${index}.json`);
    execFileSync(
      process.execPath,
      ['--expose-gc', fileURLToPath(import.meta.url), 'control-mode', file, order[index]],
      {
        cwd: repository,
        stdio: 'pipe'
      }
    );
    runs.push(await read(file));
  }

  const results = Object.fromEntries(
    [...new Set(order)].map(label => {
      const population = runs.filter(run => run.label === label);

      return [
        label,
        {
          indexed: summarize(population.flatMap(run => run.indexed.samples)),
          sequential: summarize(population.flatMap(run => run.sequential.samples)),
          sameExactValues: population.every(run => run.sameExactValues)
        }
      ];
    })
  );

  await write(output, { revision, streams: runs[0].streams, order, repetitions: 7, results, runs });
  await fs.rm(directory, { recursive: true, force: true });
}

async function measure(output, rounds) {
  assert.ok(global.gc, 'Use node --expose-gc');
  await write(output, {
    revision,
    node: process.version,
    lock: digest(await fs.readFile(path.join(root, 'package-lock.json'))),
    performance: await benchmarkStandard(rounds)
  });
}

// Four pairs in fixed AB / BA / AB / BA order, each in a fresh process with two
// warmup and five measured rounds. Every measured repetition is included.
async function paired(output, referenceRoot, referenceRevision) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sports-lib-paired-'));

  const order = [
    'reference',
    'candidate',
    'candidate',
    'reference',
    'reference',
    'candidate',
    'candidate',
    'reference'
  ];

  const runs = [];
  const rounds = 5;

  for (let index = 0; index < order.length; index++) {
    const mode = order[index];
    const file = path.join(directory, `${index}.json`);
    const runRoot = mode === 'reference' ? referenceRoot : repository;
    const runRevision = mode === 'reference' ? referenceRevision : git('rev-parse', 'HEAD');
    execFileSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), 'measure', file, String(rounds)], {
      cwd: repository,
      env: { ...process.env, SPORTSLIB_CAPTURE_ROOT: runRoot, SPORTSLIB_CAPTURE_REVISION: runRevision },
      stdio: 'pipe'
    });
    runs.push({ mode, ...(await read(file)) });
  }

  assert.ok(runs.every(run => run.node === runs[0].node && run.lock === runs[0].lock));

  const summarizeMode = mode => {
    const population = runs.filter(run => run.mode === mode);

    return Object.fromEntries(
      ['full', 'selective'].map(selection => [
        selection,
        Object.fromEntries(
          Object.keys(population[0].performance[selection])
            .filter(key => key !== 'viewSignature')
            .map(key => [key, summarize(population.flatMap(run => run.performance[selection][key].samples))])
        )
      ])
    );
  };

  const reference = summarizeMode('reference');
  const candidate = summarizeMode('candidate');

  const differences = Object.fromEntries(
    ['full', 'selective'].map(selection => [
      selection,
      Object.fromEntries(
        Object.keys(reference[selection]).map(key => [
          key,
          (100 * (candidate[selection][key].median - reference[selection][key].median)) /
            reference[selection][key].median
        ])
      )
    ])
  );

  const signatures = ['full', 'selective'].map(selection => ({
    selection,
    identical: runs.every(
      run => run.performance[selection].viewSignature === runs[0].performance[selection].viewSignature
    )
  }));

  await write(output, {
    protocol: {
      order,
      rounds,
      warmup: 2,
      inclusion: 'all measured repetitions',
      aggregation: 'pooled median and min/max'
    },
    runs,
    reference,
    candidate,
    differences,
    signatures
  });
  await fs.rm(directory, { recursive: true, force: true });
}

const [command, ...args] = process.argv.slice(2);

if (command === 'capture') await capture(args[0], Number(args[1] ?? 9), args[2]);
else if (command === 'compare') await compare(...args);
else if (command === 'controls') await controls(args[0]);
else if (command === 'control-mode') await controlMode(args[0], args[1]);
else if (command === 'measure') await measure(args[0], Number(args[1] ?? 5));
else if (command === 'paired') await paired(...args);
else
  throw new Error(
    'Usage: capture OUTPUT [ROUNDS [EXTERNAL_CORPUS]] | compare BASELINE CANDIDATE OUTPUT [ASSESSMENT_MARKDOWN] | paired OUTPUT REFERENCE_ROOT REFERENCE_REVISION'
  );
