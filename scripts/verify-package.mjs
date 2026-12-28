import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { DOMParser } from '@xmldom/xmldom';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(await readFile(path.join(packageRoot, 'package-lock.json'), 'utf8'));
const esmIndexPath = path.join(packageRoot, packageJson.exports['.'].import);
const declaredDependencyNames = Object.keys(packageJson.dependencies || {});
const bundleExternalDependencies = declaredDependencyNames.flatMap(dependencyName => [
  dependencyName,
  `${dependencyName}/*`
]);

const normalizePath = filePath => filePath.split(path.sep).join('/');

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nestedFiles = await Promise.all(
    entries.map(entry => {
      const entryPath = path.join(directory, entry.name);
      return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
    })
  );
  return nestedFiles.flat();
}

function collectModuleSpecifiers(filePath, sourceText) {
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const specifiers = [];

  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const literal = node.argument.literal;
      if (ts.isStringLiteral(literal)) {
        specifiers.push(literal.text);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return specifiers;
}

async function verifyRelativeModuleSpecifiers(files, declarationFiles) {
  for (const filePath of files) {
    const sourceText = await readFile(filePath, 'utf8');
    const relativeSpecifiers = collectModuleSpecifiers(filePath, sourceText).filter(specifier =>
      specifier.startsWith('.')
    );

    for (const specifier of relativeSpecifiers) {
      assert.ok(specifier.endsWith('.js'), `${normalizePath(filePath)} contains unstable specifier ${specifier}`);
      const emittedTargetPath = path.resolve(path.dirname(filePath), specifier);
      const targetPath = declarationFiles ? emittedTargetPath.replace(/\.js$/, '.d.ts') : emittedTargetPath;
      await assert.doesNotReject(
        access(targetPath),
        `${normalizePath(filePath)} references missing module ${specifier}`
      );
    }
  }
}

function findEntryOutput(metafile, entryFileName) {
  const normalizedEntryFileName = normalizePath(entryFileName);
  const matchingOutput = Object.entries(metafile.outputs).find(
    ([, output]) => output.entryPoint && normalizePath(output.entryPoint).endsWith(normalizedEntryFileName)
  );
  assert.ok(matchingOutput, `Unable to find bundle output for ${entryFileName}`);
  return matchingOutput;
}

function collectInitialOutputs(metafile, entryOutputPath) {
  const normalizedOutputs = new Map(
    Object.entries(metafile.outputs).map(([outputPath, output]) => [normalizePath(outputPath), output])
  );
  const pendingOutputPaths = [normalizePath(entryOutputPath)];
  const initialOutputs = new Map();

  while (pendingOutputPaths.length) {
    const outputPath = pendingOutputPaths.pop();
    if (initialOutputs.has(outputPath)) {
      continue;
    }

    const output = normalizedOutputs.get(outputPath);
    assert.ok(output, `Unable to resolve output ${outputPath}`);
    initialOutputs.set(outputPath, output);

    output.imports
      .filter(importedOutput => !importedOutput.external && importedOutput.kind !== 'dynamic-import')
      .forEach(importedOutput => {
        const normalizedImportPath = normalizePath(importedOutput.path);
        const resolvedImportPath = path.posix.normalize(
          path.posix.join(path.posix.dirname(outputPath), normalizedImportPath)
        );
        const matchingPath = normalizedOutputs.has(normalizedImportPath) ? normalizedImportPath : resolvedImportPath;
        assert.ok(normalizedOutputs.has(matchingPath), `Unable to resolve bundled import ${importedOutput.path}`);
        pendingOutputPaths.push(matchingPath);
      });
  }

  return initialOutputs;
}

function assertInputsExcluded(outputs, excludedInputFragments) {
  const retainedInputs = [...outputs.values()].flatMap(output =>
    Object.entries(output.inputs)
      .filter(([, contribution]) => contribution.bytesInOutput > 0)
      .map(([inputPath]) => normalizePath(inputPath))
  );

  excludedInputFragments.forEach(fragment => {
    assert.equal(
      retainedInputs.some(inputPath => inputPath.includes(fragment)),
      false,
      `Unexpected initial-bundle input matching ${fragment}`
    );
  });
}

function assertDependenciesExcluded(outputs) {
  const externalImports = [...outputs.values()].flatMap(output =>
    output.imports.filter(importedOutput => importedOutput.external).map(importedOutput => importedOutput.path)
  );

  declaredDependencyNames.forEach(dependencyName => {
    assert.equal(
      externalImports.some(importPath => importPath === dependencyName || importPath.startsWith(`${dependencyName}/`)),
      false,
      `Unexpected dependency in initial bundle: ${dependencyName}`
    );
  });
}

async function verifyModuleFormats() {
  const esmExports = await import(packageJson.name);
  const require = createRequire(import.meta.url);
  const fitParserEntryPath = require.resolve('fit-file-parser');
  const fitProfileEntryPath = require.resolve('fit-file-parser/profile');
  const fitSemanticProfilePath = path.join(path.dirname(fitParserEntryPath), 'profile.js');
  const fitRawEntryPath = require.resolve('fit-file-parser/raw');
  const cjsExports = require(packageJson.name);

  for (const moduleName of ['suunto-json-reader', 'suunto-native-records']) {
    const suuntoImplementationPath = require.resolve(
      path.join(packageRoot, `lib/cjs/events/adapters/importers/suunto/${moduleName}.js`)
    );

    assert.equal(
      require.cache[suuntoImplementationPath],
      undefined,
      `Loading the package root must defer ${moduleName}`
    );
  }

  const smlNormalizationPath = require.resolve(
    path.join(packageRoot, 'lib/cjs/events/adapters/importers/suunto/suunto-sml-normalization.js')
  );

  assert.equal(require.cache[smlNormalizationPath], undefined, 'Loading the package root must defer SML normalization');
  assert.equal(
    require.cache[require.resolve('fast-xml-parser')],
    undefined,
    'Loading the package root must defer the SML XML parser'
  );
  const esmMetrics = await import(`${packageJson.name}/metrics`);
  const cjsMetrics = require(`${packageJson.name}/metrics`);
  assert.deepEqual(Object.keys(esmMetrics).sort(), Object.keys(cjsMetrics).sort(), 'Metrics module formats differ');
  for (const [metrics, root] of [
    [esmMetrics, esmExports],
    [cjsMetrics, cjsExports]
  ]) {
    for (const name of Object.keys(metrics)) {
      assert.equal(metrics[name], root[name], `Metrics export ${name} differs from the package root`);
    }
    assert.equal(metrics.SportsLib, undefined);
    assert.equal(metrics.EventImporterFIT, undefined);
    assert.equal(metrics.RouteExporterFIT, undefined);
  }

  assert.equal(
    require.cache[fitParserEntryPath],
    undefined,
    'Loading the package root must not eagerly load the FIT parser entry point'
  );
  assert.notEqual(
    require.cache[fitProfileEntryPath],
    undefined,
    'Loading the package root must use the lightweight FIT profile entry point'
  );
  assert.equal(
    require.cache[fitSemanticProfilePath],
    undefined,
    'Loading the package root must not eagerly load the full FIT semantic profile'
  );
  assert.notEqual(
    require.cache[fitRawEntryPath],
    undefined,
    'Loading the package root must load the lightweight raw FIT reader'
  );

  assert.deepEqual(Object.keys(esmExports).sort(), Object.keys(cjsExports).sort(), 'ESM and CommonJS exports differ');

  for (const exports of [esmExports, cjsExports]) {
    assert.ok(exports.EventImporterSuuntoJSON.getFromJSONString instanceof Function);
    assert.ok(Array.isArray(exports.SuuntoSettingsMapper));
    assert.ok(Array.isArray(exports.SuuntoIntensityZonesMapper));
    const depth = exports.SuuntoSampleMapper.find(mapping => mapping.dataType === exports.DataDepth.type);
    assert.equal(depth.sampleField, 'Depth');
    assert.equal(depth.convertSampleValue(3.86), 3.86);
  }

  // Compare the actual shipped enum against TypeScript's unoptimized runtime.
  const enumSource = await readFile(path.join(packageRoot, 'src/activities/activity.types.ts'), 'utf8');
  const enumFile = ts.createSourceFile('activity.types.ts', enumSource, ts.ScriptTarget.Latest, true);

  const activityEnum = enumFile.statements.find(
    statement => ts.isEnumDeclaration(statement) && statement.name.text === 'ActivityTypes'
  );

  assert.ok(activityEnum);

  const emittedEnum = ts.transpileModule(activityEnum.getText(enumFile), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;

  const enumContext = { exports: {} };
  runInNewContext(emittedEnum, enumContext);
  const originalActivityTypes = enumContext.exports.ActivityTypes;

  for (const exports of [esmExports, cjsExports]) {
    assert.deepEqual(Object.entries(exports.ActivityTypes), Object.entries(originalActivityTypes));
    assert.deepEqual(
      Object.getOwnPropertyDescriptors(exports.ActivityTypes),
      Object.getOwnPropertyDescriptors(originalActivityTypes)
    );
  }

  execFileSync(process.execPath, ['--test', path.join(packageRoot, 'scripts/compact-string-enums.test.mjs')], {
    stdio: 'pipe'
  });

  assert.equal(new esmExports.User('esm-smoke-test').uid, 'esm-smoke-test');
  assert.equal(new cjsExports.User('cjs-smoke-test').uid, 'cjs-smoke-test');
  assert.equal(new esmExports.DataDistance(123).getValue(), 123);
  assert.equal(new cjsExports.DataDistance(123).getValue(), 123);
  for (const exports of [esmExports, cjsExports]) {
    const parsed = exports.readFITWorkoutReferences(new Uint8Array());
    assert.equal(parsed.status, 'invalid');
    assert.deepEqual(parsed.wahooWorkouts, []);
    const wahooReferences = [
      {
        format: 'wahoo-app-plan-v1',
        planId: '12345678',
        workoutId: null,
        startTimeUnixMs: Date.UTC(2026, 0, 1)
      }
    ];
    assert.deepEqual(
      exports.parseFITWahooWorkoutReferences(JSON.parse(JSON.stringify(wahooReferences))),
      wahooReferences
    );
    assert.throws(() => exports.parseFITWahooWorkoutReferences([{ ...wahooReferences[0], privateField: 'no' }]));
    assert.equal(exports.DataStore.FITWahooWorkoutReference, undefined);
    for (const instance of [parsed.trainingFiles, parsed.workouts, parsed.suuntoGuides]) {
      const json = JSON.parse(JSON.stringify(instance));
      assert.deepEqual(instance.constructor.fromJSON(json).toJSON(), json);
      assert.throws(() => new instance.constructor(0));
      assert.equal(exports.DataStore[instance.constructor.name], instance.constructor);
    }
  }

  const createNativeEventJson = () => ({
    activities: [],
    description: null,
    endDate: 1,
    isMerge: false,
    name: 'package-smoke-test',
    powerCurve: null,
    privacy: esmExports.Privacy.Private,
    srcFileType: esmExports.FileType.FIT,
    startDate: 0,
    stats: {}
  });
  assert.equal(esmExports.SportsLib.importFromJSON(createNativeEventJson()).name, 'package-smoke-test');
  assert.equal(cjsExports.SportsLib.importFromJSON(createNativeEventJson()).name, 'package-smoke-test');
  for (const exports of [esmExports, cjsExports]) {
    const summary = exports.EventSummary.fromJSON({
      ...createNativeEventJson(),
      id: 'summary-smoke',
      stats: { Distance: 1000 }
    });
    assert.equal(summary.getID(), 'summary-smoke');
    assert.equal(summary.getDistance().getValue(), 1000);
    assert.equal(summary.toJSON, undefined);
  }

  // The root ESM and CommonJS entry points construct different classes, but their
  // activities and native streams must interoperate without projecting raw evidence.
  const { FitBaseType, FitEncoder } = require('fit-file-parser/encoder');

  const field = (number, value, baseType = FitBaseType.Uint8) => ({
    number,
    value,
    baseType,
    size: baseType === FitBaseType.Uint32 ? 4 : baseType === FitBaseType.Uint16 ? 2 : 1
  });

  const poolStart = FitEncoder.toFitTimestamp(new Date('2026-01-01T10:00:00Z'));
  const poolEncoder = new FitEncoder();
  poolEncoder.writeMessage(0, [
    field(0, 4, FitBaseType.Enum),
    field(1, 1, FitBaseType.Uint16),
    field(4, poolStart, FitBaseType.Uint32)
  ]);

  for (const second of [600, 1800, 3000]) {
    poolEncoder.writeMessage(
      20,
      [field(253, poolStart + second, FitBaseType.Uint32), field(3, 165), field(5, 100, FitBaseType.Uint32)],
      1
    );
  }

  for (let lap = 0; lap < 2; lap++) {
    const time = poolStart + lap * 1800;
    poolEncoder.writeMessage(
      101,
      [
        field(254, lap, FitBaseType.Uint16),
        field(253, time + 1799, FitBaseType.Uint32),
        field(2, time, FitBaseType.Uint32),
        field(3, 1800000, FitBaseType.Uint32),
        field(4, 1800000, FitBaseType.Uint32),
        field(6, 1000, FitBaseType.Uint16),
        field(12, 1, FitBaseType.Enum)
      ],
      2
    );
    poolEncoder.writeMessage(
      19,
      [
        field(254, lap, FitBaseType.Uint16),
        field(253, time + 1800, FitBaseType.Uint32),
        field(2, time, FitBaseType.Uint32),
        field(7, 1800000, FitBaseType.Uint32),
        field(8, 1800000, FitBaseType.Uint32),
        field(9, 180000, FitBaseType.Uint32),
        field(32, 1, FitBaseType.Uint16),
        field(35, lap, FitBaseType.Uint16),
        field(15, 100)
      ],
      3
    );
  }

  poolEncoder.writeMessage(
    18,
    [
      field(254, 0, FitBaseType.Uint16),
      field(253, poolStart + 3600, FitBaseType.Uint32),
      field(2, poolStart, FitBaseType.Uint32),
      field(5, 5, FitBaseType.Enum),
      field(6, 17, FitBaseType.Enum),
      field(7, 3600000, FitBaseType.Uint32),
      field(8, 3600000, FitBaseType.Uint32),
      field(26, 2, FitBaseType.Uint16)
    ],
    4
  );
  const poolBytes = poolEncoder.close();
  const evidenceEncoder = new FitEncoder();
  evidenceEncoder.writeMessage(
    20,
    [
      field(253, poolStart, FitBaseType.Uint32),
      field(3, 121),
      field(28, 4242, FitBaseType.Uint16),
      field(7, 65535, FitBaseType.Uint16)
    ],
    1
  );
  evidenceEncoder.writeMessage(20, [field(253, poolStart + 1, FitBaseType.Uint32), field(3, 139)], 1);
  evidenceEncoder.writeMessage(
    18,
    [
      field(254, 0, FitBaseType.Uint16),
      field(253, poolStart + 3, FitBaseType.Uint32),
      field(2, poolStart, FitBaseType.Uint32),
      field(5, 2, FitBaseType.Enum),
      field(7, 3000, FitBaseType.Uint32),
      field(8, 3000, FitBaseType.Uint32)
    ],
    2
  );
  const evidenceBytes = evidenceEncoder.close();

  for (const [activityExports, streamExports] of [
    [esmExports, cjsExports],
    [cjsExports, esmExports]
  ]) {
    // Detached FIT evidence must remain readable across public module formats and regeneration.
    const evidenceActivity = (
      await activityExports.SportsLib.importFromFit(
        new Uint8Array(evidenceBytes).buffer,
        new activityExports.ActivityParsingOptions({ generateUnitStreams: false })
      )
    ).getFirstActivity();

    const sourceEvidence = activityExports.ActivityUtilities.getImportedSourceEvidence(evidenceActivity, 'Power');

    assert.deepEqual(
      sourceEvidence.samples.map(sample => [sample.value, sample.validity]),
      [[null, 'invalid']]
    );
    assert.equal(evidenceActivity.hasStreamData('Power'), false);
    assert.equal(evidenceActivity.hasStreamData('Accumulated Power'), false);

    for (const exports of [streamExports, activityExports, streamExports]) {
      const invalid = exports.ActivityUtilities.getImportedSourceEvidence(evidenceActivity, 'Power');
      const counter = exports.ActivityUtilities.getImportedSourceEvidence(evidenceActivity, 'Accumulated Power');
      assert.deepEqual(invalid, sourceEvidence);
      assert.notEqual(invalid.samples, sourceEvidence.samples);
      assert.ok(Object.isFrozen(invalid.samples) && Object.isFrozen(invalid.samples[0]));
      assert.deepEqual(counter.timing.compressedPowerCounters, [{ time: 0, value: 4242 }]);
      assert.ok(Object.isFrozen(counter.timing.compressedPowerCounters[0]));
      exports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(evidenceActivity);
    }

    const createActivity = (exports = activityExports, endDate = 6000, type = 'Cycling') =>
      exports.SportsLib.importFromJSON({
        ...createNativeEventJson(),
        endDate,
        activities: [
          {
            name: 'Synthetic mixed module activity',
            startDate: 0,
            endDate,
            type,
            stats: {},
            streams: [],
            laps: [],
            creator: { name: 'Synthetic', devices: [] },
            intensityZones: [],
            events: []
          }
        ]
      }).getActivities()[0];

    const activity = createActivity();

    const hr = streamExports.Stream.fromSamples('Heart Rate', [
      { id: 'one', time: 100, value: 100, evidence: { sourceId: 'synthetic' } },
      { id: 'two', time: 100, value: 118 },
      { id: 'three', time: 2100, value: 122 }
    ]);

    const samples = hr.getSamples();
    const ibi = new streamExports.IBIStream([800, 910], [900, 5000]);
    const beats = ibi.getSamples();
    activity.addStreams([hr, ibi, new streamExports.Stream('Power', [null, 200, null])]);
    activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(activity);
    assert.deepEqual(hr.getSamples(), samples);
    assert.deepEqual(activity.getStreamData(hr).slice(0, 3), [118, 118, 122]);
    activityExports.ActivityUtilities.cloneStream(activity, 'Heart Rate', 'Altitude');
    const clone = activity.getStream('Altitude');
    assert.deepEqual(clone.getSamples(), samples);
    activityExports.ActivityUtilities.shapeStream('Altitude', activity, values => values.map(value => value * 2));
    assert.deepEqual(clone.getSamples(), samples);
    assert.throws(() => activity.addDataToStream('Heart Rate', new Date(1000), 999));
    assert.throws(() => activity.addDataToStream('IBI', new Date(1000), 999));
    assert.deepEqual(ibi.getSamples(), beats);
    assert.deepEqual(ibi.getSampleTimes(), [900, 5000]);
    assert.equal(hr.getRecordingRevision(), 0);
    assert.equal(ibi.getRecordingRevision(), 0);
    const other = createActivity(streamExports);
    other.addStreams([hr]);
    streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(other);
    assert.notEqual(other.getStream('Heart Rate'), hr);
    assert.deepEqual(other.getStream('Heart Rate').getSamples(), samples);
    assert.deepEqual(other.getStreamData('Heart Rate').slice(0, 3), [118, null, 122]);
    assert.deepEqual(activity.getStreamData('Heart Rate').slice(0, 3), [118, 118, 122]);

    // The original activity class and the generator may come from different module formats.
    const edited = createActivity();

    const editable = streamExports.Stream.fromSamples(
      'Power',
      Array.from({ length: 61 }, (_, id) => ({ id, time: id * 1000, value: 200 }))
    );

    edited.endDate = new Date(60000);
    edited.addStream(editable);
    streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(edited);
    const originalGrid = editable.getData();
    const originalAverage = edited.getStat('Average Power');
    const originalRevision = editable.getRecordingRevision();
    const originalScore = activityExports.ActivityUtilities.getTrainingStressScoreEvaluations(edited);
    assert.throws(
      () =>
        edited.editAndRecalculate(() => {
          editable.updateSample(0, 0);
          throw new Error('mixed edit failed');
        }),
      /mixed edit failed/
    );
    assert.equal(editable.getData(), originalGrid);
    assert.equal(editable.getRecordingRevision(), originalRevision);
    assert.equal(edited.getStat('Average Power'), originalAverage);
    assert.equal(streamExports.ActivityUtilities.getTrainingStressScoreEvaluations(edited), originalScore);
    editable.updateSample(0, 0);
    assert.equal(edited.hasStaleCalculations(), true);
    assert.equal(edited.getStat('Average Power'), undefined);
    edited.recalculate();
    assert.equal(edited.hasStaleCalculations(), false);
    assert.equal(edited.getStat('Minimum Power').getValue(), 0);

    const rrStart = Date.parse('2026-01-01T10:00:00Z');
    const rrTime = offset => new Date(rrStart + offset).toISOString();

    const rrEvent = await streamExports.SportsLib.importFromSuunto(
      JSON.stringify({
        DeviceLog: {
          Device: { Name: 'Synthetic RR', Info: { HW: '1', SW: '1' } },
          Header: { DateTime: rrTime(0), Duration: 8.481 },
          Windows: [],
          Samples: [
            { TimeISO8601: rrTime(0), Events: [{ Activity: { ActivityType: 3 } }] },
            { TimeISO8601: rrTime(0), HR: 2 },
            { TimeISO8601: rrTime(8481), HR: 2.1, Events: [{ Lap: { Type: 'Stop' } }] }
          ],
          'R-R': { Data: Array(11).fill(771) }
        }
      }),
      new streamExports.ActivityParsingOptions({ streams: { includeTypes: ['IBI', 'Heart Rate'] } })
    );

    const rrActivity = rrEvent.getFirstActivity();
    const rr = rrActivity.getStream('IBI');
    assert.equal(rrActivity.getStream('Heart Rate').getSamples().length, 11);
    rr.removeSample(rr.getSamples()[10].id);
    activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(rrActivity);
    assert.deepEqual(
      rrActivity
        .getStream('Heart Rate')
        .getSamples()
        .map(sample => sample.value),
      [120, 126]
    );

    const structuralProvider = (backing, jsonEvidence) => {
      return {
        type: backing.type,
        useFilter(filter) {
          backing.useFilter(filter);

          return this;
        },
        clearFilters() {
          backing.clearFilters();

          return this;
        },
        hasFilter: () => backing.hasFilter(),
        getData: backing.getData.bind(backing),
        setData(data) {
          backing.setData(data);

          return this;
        },
        getIntervalSupport: () =>
          jsonEvidence ? backing.getIntervalSupport() : backing.getUnfilteredIntervalSupport(),
        getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
        getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
        isExportable: () => backing.isExportable(),
        toJSON: () => (jsonEvidence ? backing.toJSON() : { type: backing.type, data: backing.toJSON().data })
      };
    };

    for (const jsonEvidence of [false, true]) {
      const first = createActivity(activityExports, 3000);
      const second = createActivity(streamExports, 3000);
      const values = [null, 10, null, 20];
      delete values[2];
      const weights = { direction: 'ending', durations: [null, 1, null, 2] };
      const backing = new streamExports.Stream('Speed', values, weights);

      const provider = structuralProvider(backing, jsonEvidence);

      first.addStream(provider);
      provider.useFilter({ filterData: data => data.map(value => (value === null ? null : value * 10)) });
      second.addStreams([provider]);
      const owned = second.getStream('Speed');
      assert.notEqual(owned, provider);
      assert.deepEqual(owned.getData(), values);
      assert.deepEqual(owned.getIntervalSupport(), weights);
      assert.notEqual(owned.getIntervalSupport().durations, backing.getUnfilteredIntervalSupport().durations);
      streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(second);
      assert.ok(Math.abs(second.getStat('Average Speed').getValue() - 50 / 3) < 0.01);
      activityExports.ActivityUtilities.cloneStream(first, 'Speed', 'Altitude');
      const renamed = first.getStream('Altitude');
      assert.deepEqual(renamed.getData(), values);
      assert.deepEqual(renamed.getIntervalSupport(), weights);
      activityExports.ActivityUtilities.shapeStream('Speed', first, data => data.map(value => value * 2));
      const transformedSpeed = first.getStream('Speed');
      assert.deepEqual(transformedSpeed.getData(), [null, 20, null, 40]);
      assert.deepEqual(transformedSpeed.getIntervalSupport(), weights);
      assert.equal(provider.hasFilter(), true);
      backing.setData([null, 100, null, 200]);
      assert.deepEqual(owned.getData(), values);
      assert.deepEqual(renamed.getData(), values);
      activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(first);
      assert.ok(Math.abs(first.getStat('Average Speed').getValue() - 100 / 3) < 0.01);
    }

    for (const jsonEvidence of [false, true]) {
      for (const [fill, sparseSlot] of [
        [false, false],
        [true, false],
        [true, true]
      ]) {
        const first = createActivity(activityExports, 3000);
        const early = createActivity(streamExports, 3000);
        const late = createActivity(streamExports, 3000);
        const values = [null, 10, null, 20];

        if (sparseSlot) delete values[2];
        const weights = { direction: 'ending', durations: [null, 1, null, 2] };
        const backing = new streamExports.Stream('Cadence', values, weights);
        const provider = structuralProvider(backing, jsonEvidence);
        first.addStream(provider);
        early.addStreams([provider]);

        if (fill) first.addStream(new activityExports.Stream('Power', [200, 200, 200, 200]));
        streamExports.ActivityUtilities.addMissingDataToStreams(first);
        late.addStreams([provider]);

        const earlyCopy = early.getStream('Cadence'),
          lateCopy = late.getStream('Cadence');

        assert.deepEqual(lateCopy.getData(), values);
        assert.deepEqual(lateCopy.getIntervalSupport(), weights);
        assert.notEqual(earlyCopy.getIntervalSupport().durations, lateCopy.getIntervalSupport().durations);

        if (fill) assert.deepEqual(provider.getData(), [10, 10, 10, 20]);
        else assert.deepEqual(provider.getIntervalSupport(), weights);
        activityExports.ActivityUtilities.cloneStream(first, 'Cadence', 'Altitude');
        const renamed = first.getStream('Altitude');
        assert.deepEqual(renamed.getData(), values);
        assert.deepEqual(renamed.getIntervalSupport(), weights);
        activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(first);
        streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(early);
        streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(late);

        for (const target of [first, early, late]) assert.equal(target.getStat('Average Cadence').getValue(), 17);

        provider.useFilter({ filterData: data => data.map(value => (value === null ? null : value * 10)) });
        streamExports.ActivityUtilities.addMissingDataToStreams(first);
        assert.equal(provider.hasFilter(), true);
        provider.clearFilters();

        if (fill) first.removeStream('Power');
        activityExports.ActivityUtilities.addMissingDataToStreams(first);
        const afterRemoval = createActivity(streamExports, 3000);
        afterRemoval.addStream(provider);
        assert.deepEqual(afterRemoval.getStream('Cadence').getData(), values);
        assert.deepEqual(afterRemoval.getStream('Cadence').getIntervalSupport(), weights);

        if (fill) assert.equal(provider.getData()[0], null);

        if (jsonEvidence) first.addDataToStream('Cadence', new Date(1000), 50);
        else provider.setData([null, 50, null, 60]);
        streamExports.ActivityUtilities.addMissingDataToStreams(first);
        const edited = createActivity(streamExports, 3000);
        edited.addStream(provider);
        assert.equal(edited.getStream('Cadence').getIntervalSupport(), undefined);
        assert.deepEqual(earlyCopy.getIntervalSupport(), weights);
        assert.deepEqual(lateCopy.getIntervalSupport(), weights);
      }
    }

    for (const providerExports of [activityExports, streamExports]) {
      for (const exposure of ['getter', 'json', 'both']) {
        const original = createActivity(activityExports, 3000);
        const early = createActivity(providerExports, 3000);
        const values = [null, 10, null, 20];
        const backing = new providerExports.Stream('Cadence', values);
        const provider = structuralProvider(backing, false);
        const evidence = { direction: 'ending', durations: [null, 1, null, 2] };
        let visible = true;
        provider.getIntervalSupport = () =>
          visible && exposure !== 'json' && !provider.hasFilter() ? evidence : undefined;
        provider.toJSON = () => ({
          ...backing.toJSON(),
          intervalSupport: visible && exposure !== 'getter' ? evidence : undefined
        });
        const setData = provider.setData.bind(provider);
        provider.setData = data => {
          evidence.durations.fill(null);

          return setData(data);
        };

        original.addStreams([provider, new activityExports.Stream('Power', [200, 200, 200, 200])]);
        early.addStream(provider);
        providerExports.ActivityUtilities.addMissingDataToStreams(original);
        assert.deepEqual(provider.getData(), [10, 10, 10, 20]);
        original.removeStream('Power');
        activityExports.ActivityUtilities.addMissingDataToStreams(original);
        assert.deepEqual(provider.getData(), values);
        evidence.durations[1] = 1;
        evidence.durations[3] = 1;
        const corrected = { direction: 'ending', durations: [null, 1, null, 1] };
        const late = createActivity(providerExports, 3000);
        late.addStreams([provider]);
        const lateCopy = late.getStream('Cadence');
        assert.deepEqual(lateCopy.getData(), values);
        assert.deepEqual(lateCopy.getIntervalSupport(), corrected);
        activityExports.ActivityUtilities.cloneStream(original, 'Cadence', 'Altitude');
        assert.deepEqual(original.getStream('Altitude').getIntervalSupport(), corrected);
        activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(original);
        providerExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(late);
        providerExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(early);
        assert.equal(original.getStat('Average Cadence').getValue(), 15);
        assert.equal(late.getStat('Average Cadence').getValue(), 15);
        assert.equal(early.getStat('Average Cadence').getValue(), 17);
        provider.useFilter({ filterData: data => data.map(value => (value === null ? null : value * 10)) });
        const filteredAttachment = createActivity(providerExports, 3000);
        filteredAttachment.addStream(provider);
        assert.deepEqual(filteredAttachment.getStream('Cadence').getIntervalSupport(), corrected);
        provider.clearFilters();
        evidence.durations[3] = null;
        const endingAttachment = createActivity(providerExports, 3000);
        endingAttachment.addStream(provider);
        assert.deepEqual(endingAttachment.getStream('Cadence').getIntervalSupport(), {
          direction: 'ending',
          durations: [null, 1, null, null]
        });
        evidence.direction = 'starting';
        original.addStream(new activityExports.Stream('Power', [200, 200, 200, 200]));
        providerExports.ActivityUtilities.addMissingDataToStreams(original);
        const changed = createActivity(providerExports, 3000);
        changed.addStream(provider);
        assert.deepEqual(changed.getStream('Cadence').getData(), values);
        assert.deepEqual(changed.getStream('Cadence').getIntervalSupport(), {
          direction: 'starting',
          durations: [null, 1, null, null]
        });
        providerExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(changed);
        assert.equal(changed.getStat('Average Cadence').getValue(), 10);
        assert.deepEqual(lateCopy.getIntervalSupport(), corrected);
        original.removeStream('Power');
        activityExports.ActivityUtilities.addMissingDataToStreams(original);
        evidence.direction = 'ending';
        evidence.durations[1] = 1;
        evidence.durations[3] = 1;
        const repeated = createActivity(providerExports, 3000);
        repeated.addStream(provider);
        assert.deepEqual(repeated.getStream('Cadence').getIntervalSupport(), corrected);
        visible = false;
        const withoutEvidence = createActivity(providerExports, 3000);
        withoutEvidence.addStream(provider);
        assert.equal(withoutEvidence.getStream('Cadence').getIntervalSupport(), undefined);
        assert.deepEqual(withoutEvidence.getStream('Cadence').getData(), values);
      }
    }

    for (const validity of ['missing', 'invalid']) {
      for (const evidence of [{ discontinuityBefore: true }, { segmentId: 'new' }]) {
        const start = { time: 0, value: 10, evidence: { segmentId: 'old' } };
        const marker = { time: 3000, value: null, validity, evidence };
        const recorded = streamExports.Stream.fromSamples('Power', [start, marker, { time: 4000, value: 50 }]);
        const terminal = streamExports.Stream.fromSamples('Power', [start, marker]);
        const options = { resolution: 1000, fill: 'previous' };
        assert.deepEqual(recorded.getData(options), [10, null, null, null, 50]);
        assert.deepEqual(recorded.getData({ ...options, end: 4000 }), [10, null, null, null]);
        assert.deepEqual(recorded.getData({ ...options, end: 3000 }), [10, 10, 10]);
        assert.deepEqual(terminal.getData(options), [10, null, null, null]);
        recorded.releaseCachedViews();
        terminal.releaseCachedViews();
        assert.deepEqual(recorded.getData({ ...options, end: 4000 }), [10, null, null, null]);
        assert.deepEqual(terminal.getData(options), [10, null, null, null]);
      }
    }

    const score = (exports, target) => {
      exports.ActivityUtilities.getTrainingStressScoreEvaluations(target);

      return exports.ActivityUtilities.evaluateTrainingStressScoreWithCalibration(target, {
        maxHeartRate: 190,
        restingHeartRate: 55,
        lactateThresholdHR: 165
      }).hr.score;
    };

    for (const [first, last, expected] of [
      [1800, 1800, null],
      [900, 2700, 50],
      [0, 3600, 100]
    ]) {
      const scored = createActivity(activityExports, 3600000);
      const raw = Array.from({ length: 3601 }, (_, index) => (index >= first && index <= last ? 165 : null));
      const rate = new activityExports.Stream('Heart Rate', raw);
      const cadence = new activityExports.Stream('Cadence', Array(3601).fill(90));
      scored.addStreams([rate, cadence]);
      activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(scored);

      assert.equal(score(activityExports, scored), expected);
      assert.equal(score(streamExports, scored), expected);
      const cloned = createActivity(streamExports, 3600000);
      const recording = rate.clone();
      cloned.addStreams([recording, cadence.clone()]);
      assert.deepEqual(recording.getData(), raw);
      assert.equal(score(streamExports, cloned), expected);
      streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(cloned);
      assert.equal(score(activityExports, cloned), expected);
      assert.deepEqual(rate.getUnfilteredData(), raw);
      assert.deepEqual(recording.getUnfilteredData(), raw);
    }

    for (const prepare of [false, true]) {
      const scored = createActivity(activityExports, 3600000);
      const raw = Array.from({ length: 3601 }, (_, index) => (index === 1800 ? 165 : null));
      const backing = new streamExports.Stream('Heart Rate', raw);

      const provider = {
        type: backing.type,
        useFilter(filter) {
          backing.useFilter(filter);

          return this;
        },
        clearFilters() {
          backing.clearFilters();

          return this;
        },
        hasFilter: () => backing.hasFilter(),
        getData: backing.getData.bind(backing),
        setData(values) {
          backing.setData(values);

          return this;
        },
        getStreamDataByTime: backing.getStreamDataByTime.bind(backing),
        getStreamDataByDuration: backing.getStreamDataByDuration.bind(backing),
        isExportable: () => backing.isExportable(),
        toJSON: () => backing.toJSON()
      };

      scored.addStreams([provider, new activityExports.Stream('Cadence', Array(3601).fill(90))]);

      for (const exports of [activityExports, streamExports, activityExports]) {
        if (prepare) exports.ActivityUtilities.addMissingDataToStreams(scored);
        assert.equal(score(exports, scored), null);
      }

      if (prepare) {
        assert.deepEqual(provider.getData(), Array(3601).fill(165));
        scored.removeStream('Cadence');
        streamExports.ActivityUtilities.addMissingDataToStreams(scored);
        assert.deepEqual(provider.getData(), raw);
        assert.deepEqual(scored.generateTimeStream().getData(true), [1800]);
        assert.equal(score(activityExports, scored), null);
        scored.addStream(new activityExports.Stream('Cadence', Array(3601).fill(90)));
        streamExports.ActivityUtilities.addMissingDataToStreams(scored);
        assert.deepEqual(provider.getData(), Array(3601).fill(165));
        assert.equal(score(activityExports, scored), null);
      }

      provider.setData(Array(3601).fill(prepare ? 160 : 165));
      const changed = score(activityExports, scored);
      assert.ok(changed > 0);

      if (!prepare) assert.equal(changed, 100);
      assert.equal(score(streamExports, scored), changed);
      streamExports.ActivityUtilities.addMissingDataToStreams(scored);
      assert.equal(score(activityExports, scored), changed);
      assert.equal(scored.getStream('Heart Rate'), provider);
    }

    class DisplayOverride extends streamExports.Stream {
      getData(...args) {
        return super.getData(...args).map(value => (value === null ? null : value * 2));
      }
    }

    const customActivity = createActivity();
    const customStream = new DisplayOverride('Power', [11, null, 13]);
    customActivity.addStream(customStream);
    assert.deepEqual(customActivity.getStreamData('Power'), [22, null, 26]);
    assert.deepEqual(customActivity.getStreamData('Power', new Date(0), new Date(2000)), [22, null, 26]);
    assert.deepEqual(customActivity.getSquashedStreamData('Power'), [22, 26]);
    assert.deepEqual(customStream.getData(true, true), [22, 26]);
    assert.deepEqual(customStream.getSampledData({ resolution: 1000 }), [11, null, 13]);
    assert.throws(() => customStream.getData({ resolution: 1000 }), /getSampledData/);
    assert.throws(() => createActivity().addStream(customStream), /clone/);
    assert.deepEqual(customActivity.getStreamDataByDuration('Power'), [
      { time: 0, value: 22 },
      { time: 1000, value: null },
      { time: 2000, value: 26 }
    ]);
    assert.deepEqual(
      customStream.getSamples().map(sample => sample.value),
      [11, 13]
    );

    const altitudeActivity = createActivity();
    const customAltitude = new DisplayOverride('Altitude', [10, null, 20]);
    altitudeActivity.addStream(customAltitude);
    activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(altitudeActivity);
    assert.equal(altitudeActivity.getStream('Altitude'), customAltitude);
    assert.deepEqual(customAltitude.getUnfilteredData(), [10, null, 20]);
    assert.equal(altitudeActivity.getStream('Altitude Smooth').getData(true, true).length, 2);

    class SameTypeDisplay extends DisplayOverride {
      clone() {
        return new SameTypeDisplay(this.type, this.getUnfilteredData());
      }
    }

    const namedAltitude = createActivity();
    const sameTypeAltitude = new SameTypeDisplay('Altitude', [10, null, 20]);
    namedAltitude.addStream(sameTypeAltitude);
    activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(namedAltitude);
    assert.equal(namedAltitude.getStream('Altitude'), sameTypeAltitude);
    assert.equal(namedAltitude.hasStreamData('Altitude Smooth'), true);
    const swimming = createActivity(activityExports, 2000, 'Swimming');
    swimming.addStream(new SameTypeDisplay('Cadence', [30, null, 35]));
    activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(swimming);
    assert.equal(swimming.hasStreamData('Cadence'), false);
    assert.deepEqual(swimming.getStreamData('Stroke Rate'), [30, null, 35]);
    const secondAltitude = createActivity();
    secondAltitude.addStream(sameTypeAltitude);
    assert.notEqual(secondAltitude.getStream('Altitude'), sameTypeAltitude);
    assert.deepEqual(secondAltitude.getStreamData(sameTypeAltitude), [20, null, 40]);

    class BeatDisplay extends streamExports.IBIStream {
      getData(...args) {
        return super.getData(...args).map(value => (value === null ? null : value * 2));
      }
    }

    const firstBeats = createActivity(),
      secondBeats = createActivity();

    const unsafe = new BeatDisplay([800, 900], [900, 2000]);
    firstBeats.addStream(unsafe);
    assert.throws(() => secondBeats.addStream(unsafe), /clone/);
    assert.equal(secondBeats.hasStreamData('IBI'), false);

    class IndependentBeats extends BeatDisplay {
      clone() {
        return new IndependentBeats(this.getUnfilteredData(), this.getSampleTimes());
      }
    }

    const sharedBeats = new IndependentBeats([800, 900], [900, 2000]);
    firstBeats.removeStream(unsafe);
    firstBeats.addStream(sharedBeats);
    secondBeats.addStream(sharedBeats);
    const localBeats = secondBeats.getStream('IBI');
    assert.notEqual(localBeats, sharedBeats);
    assert.deepEqual(secondBeats.getStreamData(sharedBeats), [1600, 1800]);
    assert.deepEqual(localBeats.getSampleTimes(), [900, 2000]);
    sharedBeats.setData([650]);
    assert.deepEqual(secondBeats.getStreamData(sharedBeats), [1600, 1800]);
    assert.deepEqual(localBeats.getSampleTimes(), [900, 2000]);

    // Both formats must retain import occupancy, including after final selection pruning.
    for (const selective of [false, true]) {
      const time = second => new Date(Date.UTC(2025, 0, 1, 0, 0, second)).toISOString();

      const points = [0, 1, 2, 4, 5, 6]
        .map(
          second =>
            `<Trackpoint><Time>${time(second)}</Time>${
              second === 0 || second === 4
                ? `<HeartRateBpm><Value>${second === 0 ? 100 : 110}</Value></HeartRateBpm>`
                : ''
            }${second === 0 ? '<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Speed>5</Speed><Watts>200</Watts></TPX></Extensions>' : ''}</Trackpoint>`
        )
        .join('');

      const document = new DOMParser().parseFromString(
        `<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities><Activity Sport="Biking"><Lap StartTime="${time(0)}"><TotalTimeSeconds>6</TotalTimeSeconds><Track>${points}</Track></Lap></Activity></Activities></TrainingCenterDatabase>`,
        'application/xml'
      );

      const options = new activityExports.ActivityParsingOptions(
        selective ? { streams: { includeTypes: ['Heart Rate', 'Power', 'Speed'] } } : {}
      );

      const imported = (await activityExports.SportsLib.importFromTCX(document, options)).getFirstActivity();
      const rawPower = [200, null, null, null, null, null, null];
      const rawHR = [100, null, null, null, 110, null, null];
      const filledHR = [100, 100, 100, null, 110, 110, 110];
      const recordedTime = [0, null, null, null, 4, null, null];

      if (selective)
        assert.deepEqual(
          imported
            .getAllStreams()
            .map(stream => stream.type)
            .sort(),
          ['Heart Rate', 'Power', 'Speed']
        );

      for (const exports of [streamExports, activityExports, streamExports]) {
        assert.deepEqual(imported.getStreamData('Heart Rate'), filledHR);
        assert.deepEqual(imported.generateTimeStream().getData(), recordedTime);
        assert.deepEqual(imported.getStreamData('Power'), rawPower);
        const heartRate = imported.getStream('Heart Rate');
        assert.equal(heartRate.hasNativeObservations(), true);
        assert.deepEqual(
          heartRate
            .getSamples()
            .map(({ time, value, evidence }) => [time, value, evidence.sourceTrackId, evidence.sourceLapId]),
          [
            [0, 100, 0, 0],
            [4000, 110, 0, 0]
          ]
        );
        assert.deepEqual(
          imported
            .getStream('Power')
            .getSamples()
            .map(({ time, value }) => [time, value]),
          [[0, 200]]
        );
        exports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(imported);
      }

      assert.deepEqual(imported.getStreamData('Heart Rate'), filledHR);
      assert.deepEqual(imported.generateTimeStream().getData(), recordedTime);

      if (selective) imported.removeStream('Power');
      else imported.getStream('Power').setData(rawPower);
      streamExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(imported);
      assert.deepEqual(imported.getStreamData('Heart Rate'), rawHR);
      assert.deepEqual(imported.generateTimeStream().getData(), [0, null, null, null, 4, null, null]);
      activityExports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(imported);
      assert.deepEqual(imported.getStreamData('Heart Rate'), rawHR);
    }

    // Recorded pool HR must remain sparse across both formats and final selective pruning.
    for (const selective of [false, true]) {
      const poolOptions = { generateUnitStreams: false };

      if (selective) poolOptions.streams = { includeTypes: ['Heart Rate', 'Distance', 'Speed'] };

      const options = new activityExports.ActivityParsingOptions(poolOptions);

      const pool = (
        await activityExports.SportsLib.importFromFit(
          poolBytes.buffer.slice(poolBytes.byteOffset, poolBytes.byteOffset + poolBytes.byteLength),
          options
        )
      ).getFirstActivity();

      const recordedHR = pool.getStreamData('Heart Rate').slice();
      const initialTime = pool.generateTimeStream().getData().slice();
      assert.equal(recordedHR.filter(Number.isFinite).length, 3);
      assert.equal(recordedHR[1200], null);

      if (selective)
        assert.deepEqual(
          pool
            .getAllStreams()
            .map(stream => stream.type)
            .sort(),
          ['Distance', 'Heart Rate', 'Speed']
        );

      for (const exports of [streamExports, activityExports, streamExports]) {
        exports.ActivityUtilities.generateMissingStreamsAndStatsForActivity(pool);
        assert.deepEqual(pool.getStreamData('Heart Rate'), recordedHR);
        assert.deepEqual(pool.generateTimeStream().getData(), initialTime);
      }
    }
  }

  return Object.keys(esmExports).length;
}

async function verifyTypeDeclarations(temporaryDirectory) {
  const typeScriptPath = path.join(packageRoot, 'node_modules/typescript/bin/tsc');
  const fixtureNames = ['package-types.cts', 'package-types.mts'];
  const fixturePaths = fixtureNames.map(fixtureName => path.join(temporaryDirectory, fixtureName));
  await Promise.all(
    fixtureNames.map((fixtureName, index) =>
      copyFile(path.join(packageRoot, 'scripts/fixtures', fixtureName), fixturePaths[index])
    )
  );

  const compile = (module, moduleResolution, fixtures) =>
    execFileSync(
      process.execPath,
      [
        typeScriptPath,
        '--lib',
        'es2020,dom',
        '--module',
        module,
        '--moduleResolution',
        moduleResolution,
        '--ignoreDeprecations',
        '6.0',
        '--noEmit',
        '--skipLibCheck',
        '--strict',
        '--target',
        'es2020',
        '--typeRoots',
        path.join(packageRoot, 'node_modules/@types'),
        ...fixtures
      ],
      { cwd: temporaryDirectory, stdio: 'inherit' }
    );

  compile('NodeNext', 'NodeNext', fixturePaths);
  compile('commonjs', 'node', [fixturePaths[0]]);
  compile('esnext', 'bundler', [fixturePaths[1]]);
}

async function verifySpecifierRewriter(temporaryDirectory) {
  const fixtureDirectory = path.join(temporaryDirectory, 'specifier-rewriter');
  const inputPath = path.join(fixtureDirectory, 'input.d.ts');
  await mkdir(fixtureDirectory);
  await Promise.all([
    writeFile(
      inputPath,
      [
        'export type InlineType = import("./target").Target;',
        'import Alias = require("./target");',
        'export { Alias };',
        ''
      ].join('\n'),
      'utf8'
    ),
    writeFile(path.join(fixtureDirectory, 'target.js'), 'export {};\n', 'utf8'),
    writeFile(path.join(fixtureDirectory, 'target.d.ts'), 'export interface Target {}\n', 'utf8')
  ]);

  execFileSync(
    process.execPath,
    [path.join(packageRoot, 'scripts/rewrite-esm-specifiers.mjs'), fixtureDirectory, '.d.ts'],
    { stdio: 'pipe' }
  );
  const rewrittenDeclaration = await readFile(inputPath, 'utf8');
  assert.ok(rewrittenDeclaration.includes('import("./target.js")'));
  assert.ok(rewrittenDeclaration.includes('require("./target.js")'));
}

async function verifyBuildLayout() {
  const sourceRoot = path.join(packageRoot, 'src');
  const sourceFiles = (await listFiles(sourceRoot)).filter(filePath => {
    const relativeSourcePath = normalizePath(path.relative(sourceRoot, filePath));
    return filePath.endsWith('.ts') && !filePath.endsWith('.spec.ts') && !relativeSourcePath.startsWith('specs/');
  });
  const esmFiles = await listFiles(path.join(packageRoot, 'lib/esm'));
  const cjsFiles = await listFiles(path.join(packageRoot, 'lib/cjs'));
  const allBuildFiles = [...esmFiles, ...cjsFiles].map(normalizePath);
  const esmJavaScriptFiles = esmFiles.filter(filePath => filePath.endsWith('.js'));
  const esmDeclarationFiles = esmFiles.filter(filePath => filePath.endsWith('.d.ts'));
  const cjsJavaScriptFiles = cjsFiles.filter(filePath => filePath.endsWith('.js'));
  const cjsDeclarationFiles = cjsFiles.filter(filePath => filePath.endsWith('.d.ts'));

  assert.equal(esmJavaScriptFiles.length, sourceFiles.length, 'Not every source module was emitted as ESM');
  assert.equal(esmJavaScriptFiles.length, esmDeclarationFiles.length, 'ESM modules and declarations differ');
  assert.equal(cjsJavaScriptFiles.length, esmJavaScriptFiles.length, 'ESM and CommonJS module counts differ');
  assert.equal(cjsDeclarationFiles.length, 0, 'CommonJS contains duplicate declarations');
  assert.equal(
    allBuildFiles.some(filePath => /\.spec\.(?:js|d\.ts)$/.test(filePath)),
    false,
    'Tests leaked into lib'
  );
  assert.ok((await stat(esmIndexPath)).size < 100_000, 'ESM entry point appears to be bundled');
  for (const name of ['fit-workout-references', 'wahoo-workout-references']) {
    const workoutReferenceModulePath = path.join(packageRoot, `lib/esm/fit/${name}.js`);
    const workoutReferenceSpecifiers = collectModuleSpecifiers(
      workoutReferenceModulePath,
      await readFile(workoutReferenceModulePath, 'utf8')
    );
    assert.deepEqual(
      workoutReferenceSpecifiers.filter(
        specifier => specifier === 'fit-file-parser' || specifier.startsWith('fit-file-parser/')
      ),
      ['fit-file-parser/raw'],
      'The synchronous workout-reference reader must use only the lightweight raw FIT entry point'
    );
  }
  await verifyRelativeModuleSpecifiers(esmJavaScriptFiles, false);
  await verifyRelativeModuleSpecifiers(esmDeclarationFiles, true);
  for (const format of ['esm', 'cjs']) {
    const formatPackageJson = JSON.parse(await readFile(path.join(packageRoot, `lib/${format}/package.json`), 'utf8'));
    assert.equal(formatPackageJson.sideEffects, false, `${format} package metadata masks side-effect information`);
  }
  await assert.rejects(access(path.join(packageRoot, 'out-tsc/esm')), { code: 'ENOENT' });
}

async function bundleFixture(temporaryDirectory, fixtureName, overrides = {}) {
  const fixturePath = path.join(temporaryDirectory, fixtureName);
  const outputDirectory = path.join(temporaryDirectory, 'startup');
  await copyFile(path.join(packageRoot, 'scripts/fixtures', fixtureName), fixturePath);

  return build({
    absWorkingDir: temporaryDirectory,
    bundle: true,
    chunkNames: 'chunks/[name]-[hash]',
    entryNames: '[name]',
    entryPoints: [fixturePath],
    // Bundle fit-file-parser so the startup check detects accidental static imports.
    // Its supported activity/route import paths are dynamic and must remain lazy.
    external: bundleExternalDependencies.filter(specifier => !specifier.startsWith('fit-file-parser')),
    nodePaths: [path.join(packageRoot, 'node_modules')],
    format: 'esm',
    logLevel: 'silent',
    metafile: true,
    minify: true,
    outExtension: { '.js': '.mjs' },
    outdir: outputDirectory,
    platform: 'browser',
    splitting: true,
    target: 'es2020',
    treeShaking: true,
    write: false,
    ...overrides
  });
}

async function verifyMetricsWorker(temporaryDirectory) {
  const result = await bundleFixture(temporaryDirectory, 'metrics-worker.mjs', { external: [] });
  // Inspect every emitted chunk: unused dynamic chunks also count against consumer budgets.
  const outputs = new Map(Object.entries(result.metafile.outputs));
  assertInputsExcluded(outputs, ['/node_modules/fit-file-parser/', '/events/adapters/', '/routes/adapters/']);
  assert.equal(result.outputFiles.length, 1, 'Metrics worker emitted unexpected asynchronous chunks');
  const context = {};
  runInNewContext(result.outputFiles[0].text, context, { timeout: 5000 });
  assert.deepEqual(Array.from(context.metricsWorkerSmoke), [0, null, 7.2, 1000, 250]);
  return result.outputFiles[0].contents.byteLength;
}

function assertActivityMetadataBudget(initialOutputs) {
  // The expanded sport catalog and synchronous provider resolver are intentional startup metadata.
  // Distinct disciplines/classes add catalog metadata; decoder exclusions remain unchanged.
  // Bound their contributions separately so increasing the total does not hide an unrelated eager import.
  const inputBytes = suffix =>
    [...initialOutputs.values()].reduce(
      (total, output) =>
        total +
        Object.entries(output.inputs).reduce(
          (inputTotal, [inputPath, contribution]) =>
            inputTotal + (normalizePath(inputPath).endsWith(suffix) ? contribution.bytesInOutput : 0),
          0
        ),
      0
    );
  const catalogBytes = inputBytes('/activities/activity.types.js');
  const providerMappingBytes = inputBytes('/activities/activity-types.provider.js');
  assert.ok(
    catalogBytes <= 43_000,
    `Activity catalog contributes ${catalogBytes} startup bytes; expected at most 43000`
  );
  assert.ok(
    providerMappingBytes <= 20_000,
    `Provider mappings contribute ${providerMappingBytes} startup bytes; expected at most 20000`
  );
}

async function verifyRepresentativeTreeShaking(temporaryDirectory) {
  const fixtureName = 'representative-startup.mjs';
  const result = await bundleFixture(temporaryDirectory, fixtureName);

  const [entryOutputPath] = findEntryOutput(result.metafile, fixtureName);
  const initialOutputs = collectInitialOutputs(result.metafile, entryOutputPath);
  const initialBytes = [...initialOutputs.values()].reduce((total, output) => total + output.bytes, 0);
  const initialOutputPaths = new Set(
    [...initialOutputs.keys()].map(outputPath =>
      normalizePath(path.isAbsolute(outputPath) ? outputPath : path.resolve(temporaryDirectory, outputPath))
    )
  );
  const initialOutputFiles = result.outputFiles.filter(outputFile =>
    initialOutputPaths.has(normalizePath(outputFile.path))
  );
  assert.equal(initialOutputFiles.length, initialOutputs.size, 'Unable to inspect every initial bundle output');
  const initialOutputText = initialOutputFiles.map(outputFile => outputFile.text).join('\n');

  assertActivityMetadataBudget(initialOutputs);
  assert.ok(initialBytes <= 85_000, `Representative startup bundle is ${initialBytes} bytes; expected at most 85000`);
  assertInputsExcluded(initialOutputs, [
    '/node_modules/fit-file-parser/',
    '/node_modules/fit-parser/',
    '/events/adapters/importers/',
    '/events/adapters/exporters/',
    '/routes/adapters/',
    '/geodesy/',
    '/data/ibi/data.ibi.filters.',
    '/events/utilities/activity.utilities.'
  ]);
  assertDependenciesExcluded(initialOutputs);
  declaredDependencyNames.forEach(dependencyName => {
    assert.equal(
      initialOutputText.includes(dependencyName),
      false,
      `Unexpected dependency reference in initial bundle: ${dependencyName}`
    );
  });

  return initialBytes;
}

async function verifySportsLibFacadeStartup(temporaryDirectory) {
  const fixtureName = 'sportslib-facade-startup.mjs';
  const result = await bundleFixture(temporaryDirectory, fixtureName);
  const [entryOutputPath] = findEntryOutput(result.metafile, fixtureName);
  const initialOutputs = collectInitialOutputs(result.metafile, entryOutputPath);
  const initialBytes = [...initialOutputs.values()].reduce((total, output) => total + output.bytes, 0);
  const retainedInputs = [...initialOutputs.values()].flatMap(output =>
    Object.entries(output.inputs)
      .filter(([, contribution]) => contribution.bytesInOutput > 0)
      .map(([inputPath, contribution]) => ({
        inputPath: normalizePath(inputPath),
        bytes: contribution.bytesInOutput
      }))
  );
  const fitParserInputs = retainedInputs.filter(({ inputPath }) =>
    inputPath.includes('/node_modules/fit-file-parser/')
  );
  const fitParserBytes = fitParserInputs.reduce((total, input) => total + input.bytes, 0);

  // Stream growth is diagnostic. The facade budget applies to the entire startup bundle.
  const streamBytes = retainedInputs
    .filter(({ inputPath }) =>
      /\/streams\/(stream|ibi-stream|native-stream|stream-sampling|stream-views)\.js$/.test(inputPath)
    )
    .reduce((total, input) => total + input.bytes, 0);

  const streamGrowth = Math.max(0, streamBytes - 2_617);
  assertInputsExcluded(initialOutputs, [
    '/events/adapters/importers/suunto/suunto-summary.js',
    '/events/adapters/importers/suunto/suunto-json-reader.js',
    '/events/adapters/importers/suunto/suunto-native-records.js',
    '/events/adapters/importers/suunto/suunto-sml-normalization.js'
  ]);
  assertActivityMetadataBudget(initialOutputs);
  assert.ok(
    fitParserBytes <= 30_000,
    `SportsLib facade includes ${fitParserBytes} initial fit-file-parser bytes; expected at most 30000`
  );
  assert.ok(
    fitParserInputs.some(({ inputPath }) => inputPath.endsWith('/fit-file-parser/dist/profile-lookup.js')),
    'SportsLib facade startup must exercise the lightweight FIT profile entry point'
  );
  assert.ok(
    fitParserInputs.some(({ inputPath }) => inputPath.endsWith('/fit-file-parser/dist/profile-lookup-data.js')),
    'SportsLib facade startup must use fit-file-parser as the authoritative lookup-map owner'
  );
  assertInputsExcluded(initialOutputs, [
    '/fit-file-parser/dist/binary.js',
    '/fit-file-parser/dist/fit-parser.js',
    '/fit-file-parser/dist/profile.js'
  ]);

  return { initialBytes, fitParserBytes, streamGrowth };
}

async function verifyWorkoutReferenceBrowser(temporaryDirectory) {
  const fixturePath = path.join(temporaryDirectory, 'workout-references.mjs');
  await copyFile(path.join(packageRoot, 'scripts/fixtures/workout-references.mjs'), fixturePath);
  const bundle = await build({
    entryPoints: [fixturePath],
    bundle: true,
    external: bundleExternalDependencies.filter(specifier => !specifier.startsWith('fit-file-parser')),
    metafile: true,
    nodePaths: [path.join(packageRoot, 'node_modules')],
    platform: 'browser',
    target: 'es2020',
    format: 'iife',
    write: false,
    logLevel: 'silent'
  });
  const outputs = new Map(Object.entries(bundle.metafile.outputs));
  assertDependenciesExcluded(outputs);
  assertInputsExcluded(outputs, [
    '/fit-file-parser/dist/fit-parser.js',
    '/fit-file-parser/dist/profile.js',
    '/fit-file-parser/dist/profile-lookup.js'
  ]);
  const context = { ArrayBuffer, Uint8Array, DataView, TextDecoder, TextEncoder };
  runInNewContext(bundle.outputFiles[0].text, context, { timeout: 5000 });
  assert.deepEqual(Array.from(context.workoutReferenceSmoke), [true, true, true, true, true, true, true]);
}

function verifyPackContents() {
  const packOutput = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packageRoot,
    encoding: 'utf8'
  });
  const [pack] = JSON.parse(packOutput);
  const paths = pack.files.map(file => normalizePath(file.path));
  const unexpectedFiles = paths.filter(
    filePath => !['LICENSE', 'README.md', 'package.json'].includes(filePath) && !filePath.startsWith('lib/')
  );

  assert.deepEqual(unexpectedFiles, [], `Unexpected package files: ${unexpectedFiles.join(', ')}`);
  assert.equal(
    paths.some(filePath => /\.spec\.(?:js|d\.ts)$/.test(filePath)),
    false,
    'Tests leaked into package'
  );
  assert.equal(
    paths.some(filePath => filePath.startsWith('lib/cjs/') && filePath.endsWith('.d.ts')),
    false
  );
  return pack;
}

assert.equal(packageLock.version, packageJson.version);
assert.equal(packageLock.packages[''].version, packageJson.version);
assert.equal(packageJson.sideEffects, false);
assert.deepEqual(Object.keys(packageJson.exports), ['.', './metrics']);
assert.equal(packageJson.main, 'lib/cjs/index.js');
assert.equal(packageJson.module, 'lib/esm/index.js');
assert.equal(packageJson.types, 'lib/esm/index.d.ts');
assert.equal(packageJson.exports['.'].types, './lib/esm/index.d.ts');
assert.equal(packageJson.exports['.'].import, './lib/esm/index.js');
assert.equal(packageJson.exports['.'].require, './lib/cjs/index.js');
assert.deepEqual(packageJson.exports['./metrics'], {
  types: './lib/esm/metrics.d.ts',
  import: './lib/esm/metrics.js',
  require: './lib/cjs/metrics.js'
});

const temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'sports-lib-package-verification-'));
try {
  const packageLinkDirectory = path.join(temporaryDirectory, 'node_modules/@sports-alliance');
  const packageLink = path.join(packageLinkDirectory, 'sports-lib');
  await mkdir(packageLinkDirectory, { recursive: true });
  await mkdir(packageLink);
  await copyFile(path.join(packageRoot, 'package.json'), path.join(packageLink, 'package.json'));
  await cp(path.join(packageRoot, 'lib'), path.join(packageLink, 'lib'), { recursive: true });

  await verifyBuildLayout();
  const rootExportCount = await verifyModuleFormats();
  await verifySpecifierRewriter(temporaryDirectory);
  await verifyTypeDeclarations(temporaryDirectory);
  await verifyWorkoutReferenceBrowser(temporaryDirectory);
  const metricsWorkerBytes = await verifyMetricsWorker(temporaryDirectory);
  const representativeBundleBytes = await verifyRepresentativeTreeShaking(temporaryDirectory);
  const facadeStartup = await verifySportsLibFacadeStartup(temporaryDirectory);
  const pack = verifyPackContents();

  console.log(
    `Verified ${rootExportCount} exports, ${representativeBundleBytes} startup bytes, ` +
      `${facadeStartup.initialBytes} SportsLib facade bytes ` +
      `(${facadeStartup.fitParserBytes} from fit-file-parser, ${facadeStartup.streamGrowth} extra stream bytes), ${metricsWorkerBytes} metrics worker bytes, ` +
      `and ${pack.entryCount} packed files.`
  );
  const facadeLimitBytes = 601_000;
  assert.ok(
    facadeStartup.initialBytes <= facadeLimitBytes,
    `SportsLib facade startup is ${facadeStartup.initialBytes} bytes; expected at most ${facadeLimitBytes}`
  );
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
