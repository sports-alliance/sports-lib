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

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const digest = value =>
  createHash('sha256')
    .update(JSON.stringify(value) ?? 'undefined')
    .digest('hex');

const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const write = async (file, value) => fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');

const summarize = samples => {
  const sorted = samples.slice().sort((a, b) => a - b);

  return { median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted.at(-1), samples };
};

const elapsed = start => performance.now() - start;

async function capture(output, rounds, externalCorpus) {
  assert.ok(global.gc, 'Use node --expose-gc');
  assert.ok(Number.isInteger(rounds) && rounds >= 5, 'At least five rounds required');
  const lib = require('../lib/cjs/index.js');
  const { DOMParser } = require('@xmldom/xmldom');
  const { SportsLib, ActivityParsingOptions, ActivityUtilities, Stream, EventImporterSuuntoSML } = lib;
  const full = new ActivityParsingOptions();
  const selected = new ActivityParsingOptions({ streams: { includeTypes: ['Heart Rate', 'Power'] } });
  const selectedTypes = new Set(selected.streams.includeTypes);

  const tracked = git('ls-files', 'samples')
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
      chart = [];

    for (let round = 0; round < rounds + 2; round++) {
      global.gc();
      global.gc();
      const before = process.memoryUsage().heapUsed;
      const start = performance.now();
      const events = [];

      for (const input of standard) events.push(await importFile('fit', input, options));
      const importMs = elapsed(start);
      global.gc();
      const importBytes = process.memoryUsage().heapUsed - before;
      const streams = events.flatMap(event => event.getActivities().flatMap(activity => activity.getAllStreams()));
      const views = streams.map(stream => stream.getData());
      let checksum = 0;
      const chartStart = performance.now();

      for (let repeat = 0; repeat < 10000; repeat++) {
        for (const stream of streams) {
          const data = stream.getData();
          checksum += data.length + (data[repeat % data.length] ?? 0);
        }
      }

      const chartMs = elapsed(chartStart);
      const peakBytes = process.memoryUsage().heapUsed - before;
      assert.ok(views.length);
      assert.notEqual(checksum, undefined);
      events.length = streams.length = views.length = 0;

      if (round >= 2) {
        time.push(importMs);
        retained.push(importBytes);
        peak.push(peakBytes);
        chart.push(chartMs);
      }
    }

    performanceResults[label] = {
      importMs: summarize(time),
      retainedBytes: summarize(retained),
      observedHeapBytesWithViews: summarize(peak),
      cachedChartMs: summarize(chart)
    };
  }

  if (Stream.fromSamples) {
    performanceResults.native = [];

    for (const hz of [1, 4, 10, 20, 50, 100]) {
      const count = 600 * hz;
      const samples = Array.from({ length: count }, (_, index) => ({ time: (index * 1000) / hz, value: index % 251 }));
      global.gc();
      global.gc();
      const before = process.memoryUsage().heapUsed;
      const start = performance.now();
      const stream = Stream.fromSamples('Power', samples);
      const storageMs = elapsed(start);
      global.gc();
      const retainedBytes = process.memoryUsage().heapUsed - before;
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
      global.gc();
      const retainedWithViews = process.memoryUsage().heapUsed - before;
      performanceResults.native.push({
        hz,
        count,
        storageMs,
        retainedBytes,
        iterationMs,
        coldMs,
        customMs,
        retainedWithViews,
        checksum
      });
    }
  }

  await write(output, {
    revision: git('rev-parse', 'HEAD'),
    version: require('../package.json').version,
    environment: {
      node: process.version,
      os: os.platform(),
      arch: os.arch(),
      cpu: os.cpus()[0].model,
      rounds,
      lock: digest(JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8')))
    },
    records,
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
      gainedScores: 0,
      lostScores: 0,
      changedMethods: 0,
      changedNumericStats: 0,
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

        result.gainedScores += Number(a?.score == null && b?.score != null);
        result.lostScores += Number(a?.score != null && b?.score == null);
        result.changedMethods += Number(a?.method !== b?.method);
      }
    }

    for (const [old, next] of pairs) {
      for (const type of new Set([...Object.keys(old), ...Object.keys(next)])) {
        const a = old[type],
          b = next[type];

        if (Number.isFinite(a) && Number.isFinite(b) && a !== b) {
          result.changedNumericStats++;
          result.maxAbsoluteStatChange = Math.max(result.maxAbsoluteStatChange, Math.abs(a - b));
        } else if (Number.isFinite(a) && !Number.isFinite(b)) result.lostNumericStats++;
        else if (!Number.isFinite(a) && Number.isFinite(b)) result.gainedNumericStats++;
      }
    }
  }

  return totals;
}

async function compare(referenceFile, candidateFile, output) {
  const reference = await read(referenceFile),
    candidate = await read(candidateFile);

  const totals = compareRecords(reference.records, candidate.records);

  const lines = [
    '# Milestone comparison',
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
    ['observedHeapBytesWithViews', Infinity]
  ]) {
    for (const mode of ['full', 'selective']) {
      const a = reference.performance[mode][field].median,
        b = candidate.performance[mode][field].median;

      const change = (100 * (b - a)) / a;
      lines.push(
        `| ${mode} ${field} | ${a.toFixed(2)} | ${b.toFixed(2)} | ${change.toFixed(2)}% | ${mode === 'full' && Number.isFinite(budget) ? `${budget}%` : 'Report'} | ${mode === 'full' && change > budget ? 'Failed' : 'Measured'} |`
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
    '## Aggregate details',
    '',
    '```json',
    JSON.stringify(
      {
        corpus: totals,
        referencePerformance: reference.performance,
        candidatePerformance: candidate.performance,
        environment: candidate.environment
      },
      null,
      2
    ),
    '```',
    ''
  );
  await fs.writeFile(output, lines.join('\n'));
}

const [command, ...args] = process.argv.slice(2);

if (command === 'capture') await capture(args[0], Number(args[1] ?? 9), args[2]);
else if (command === 'compare') await compare(...args);
else throw new Error('Usage: capture OUTPUT [ROUNDS [EXTERNAL_CORPUS]] | compare BASELINE CANDIDATE OUTPUT');
