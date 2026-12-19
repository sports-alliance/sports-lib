// Run on a built checkout, using the same Node runtime and fixture selection at each checkpoint.
// Capture files contain recording-level digests and values. Keep them outside version control.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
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

const digest = value =>
  createHash('sha256')
    .update(JSON.stringify(value) ?? 'undefined')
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

function heapAndBuffers() {
  const memory = process.memoryUsage();

  return memory.heapUsed + memory.arrayBuffers;
}

async function capture(output, rounds, externalCorpus) {
  assert.ok(global.gc, 'Use node --expose-gc');
  assert.ok(Number.isInteger(rounds) && rounds >= 5, 'At least five rounds required');
  const lib = require('./lib/cjs/index.js');
  const { DOMParser } = require('@xmldom/xmldom');
  const { SportsLib, ActivityParsingOptions, ActivityUtilities, Stream, EventImporterSuuntoSML } = lib;
  const full = new ActivityParsingOptions();
  const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate', 'Power'] } });
  const selectedTypes = new Set(selected.streams.includeTypes);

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
    for (const file of files) {
      const type = path.extname(file).slice(1).toLowerCase();
      const entry = { type, cohort: records.length < tracked.length ? 'existing' : 'external' };

      try {
        const bytes = await fs.readFile(file);
        entry.input = digest(bytes);
        const event = await importFile(type, bytes, new ActivityParsingOptions());
        const json = event.toJSON();
        entry.full = {
          stats: json.stats,
          curve: json.powerCurve,
          activities: event.getActivities().map(reportActivity)
        };
        entry.serializedBytes = Buffer.byteLength(JSON.stringify(json));
        const restored = await SportsLib.importFromJSON(JSON.parse(JSON.stringify(json)));
        entry.roundTrip = digest(restored.getActivities().map(streamMap));

        if (type !== 'json' || JSON.parse(bytes.toString()).DeviceLog) {
          try {
            const selective = await importFile(
              type,
              bytes,
              new ActivityParsingOptions({ streams: { includeTypes: [...selectedTypes] } })
            );

            entry.selective = selective.getActivities().map(streamMap);
            entry.selectiveMatches = selective.getActivities().every((activity, index) => {
              const expected = Object.entries(entry.full.activities[index]?.streams ?? {}).filter(([key]) =>
                selectedTypes.has(key)
              );

              const actual = streamMap(activity);

              return expected.every(([key, hash]) => actual[key] === hash);
            });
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

  // Benchmark fixed, existing FIT fixtures in warm processes. Retain all events in each round.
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
      allocation = [];

    for (let round = 0; round < rounds + 2; round++) {
      global.gc();
      global.gc();
      const before = heapAndBuffers();
      const start = performance.now();
      const events = [];

      for (const input of standard) events.push(await importFile('fit', input, options));
      const importMs = elapsed(start);
      const importPeak = heapAndBuffers() - before;
      global.gc();
      const importBytes = heapAndBuffers() - before;
      const streams = events.flatMap(event => event.getActivities().flatMap(activity => activity.getAllStreams()));
      const views = streams.map(stream => stream.getData());
      readIndexedChart(streams, 10000);
      retrieveChart(streams, 10000);
      const chartStart = performance.now();
      const checksum = readIndexedChart(streams, 20000);
      const chartMs = elapsed(chartStart);
      const retrievalStart = performance.now();
      const lengths = retrieveChart(streams, 20000);
      const retrievalMs = elapsed(retrievalStart);
      const peakBytes = Math.max(importPeak, heapAndBuffers() - before);
      assert.ok(views.length && lengths > 0);
      assert.notEqual(checksum, undefined);
      events.length = streams.length = views.length = 0;

      if (round >= 2) {
        time.push(importMs);
        retained.push(importBytes);
        peak.push(peakBytes);
        chart.push(chartMs);
        retrieval.push(retrievalMs);
        allocation.push(Math.max(0, importPeak - importBytes));
      }
    }

    performanceResults[label] = {
      importMs: summarize(time),
      retainedBytes: summarize(retained),
      observedHeapBytesWithViews: summarize(peak),
      cachedChartMs: summarize(chart),
      cachedRetrievalMs: summarize(retrieval),
      transientImportBytes: summarize(allocation)
    };
  }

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
          delete globalThis.sportsLibCheckpointStream;
          global.gc();
          global.gc();
          const before = heapAndBuffers();
          const start = performance.now();
          const stream = Stream.fromSamples('Power', samples);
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
          assert.equal(samples.length, count);
          assert.equal(stream.getNativeSampling().kind, irregular ? 'irregular' : 'regular');

          if (round)
            measurements.push({
              storageMs,
              retainedBytes,
              iterationMs,
              coldMs,
              customMs,
              retainedWithViews,
              peakObservedBytes,
              checksum
            });
        }

        delete globalThis.sportsLibCheckpointStream;
        delete globalThis.sportsLibCheckpointInputs;

        const metrics = Object.fromEntries(
          Object.keys(measurements[0]).map(key => [key, summarize(measurements.map(run => run[key]))])
        );

        performanceResults.native.push({ hz, count, layout: irregular ? 'irregular' : 'regular', ...metrics });
      }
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
    result.changedFull += Number(digest(before.full) !== digest(after.full));
    result.changedSelective += Number(
      digest(before.selective ?? null) !== digest(after.selective ?? null) ||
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
      result.changedScoring += Number(digest(old.scoring) !== digest(next.scoring));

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
    '## Performance',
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
    ['transientImportBytes', Infinity]
  ]) {
    for (const mode of ['full', 'selective']) {
      if (!reference.performance[mode][field] || !candidate.performance[mode][field]) continue;

      const a = reference.performance[mode][field].median,
        b = candidate.performance[mode][field].median;

      const change = (100 * (b - a)) / a;
      lines.push(
        `| ${mode} ${field} | ${a.toFixed(2)} | ${b.toFixed(2)} | ${change.toFixed(2)}% | ${mode === 'full' && Number.isFinite(budget) ? `${budget}%` : 'Report'} | ${mode === 'full' && Number.isFinite(budget) ? (change > budget ? 'Failed' : 'Passed') : 'Measured'} |`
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

const [command, ...args] = process.argv.slice(2);

if (command === 'capture') await capture(args[0], Number(args[1] ?? 9), args[2]);
else if (command === 'compare') await compare(...args);
else
  throw new Error(
    'Usage: capture OUTPUT [ROUNDS [EXTERNAL_CORPUS]] | compare BASELINE CANDIDATE OUTPUT [ASSESSMENT_MARKDOWN]'
  );
