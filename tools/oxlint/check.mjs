import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const oxlint = fileURLToPath(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')));
const config = 'oxlint.anti-slop.json';
const adoptionPath = 'tools/oxlint/adoption-revision';
const maxBuffer = 64 * 1024 * 1024;
const script = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

function git(...args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', maxBuffer });
}

function stagedSnapshot(directory) {
  const index = join(directory, 'index');
  const objects = join(directory, 'objects');
  const cwd = join(directory, 'source');
  const repositoryObjects = git('rev-parse', '--path-format=absolute', '--git-path', 'objects').replace(/\n$/, '');

  const env = {
    ...process.env,
    GIT_INDEX_FILE: index,
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: [JSON.stringify(repositoryObjects), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES]
      .filter(Boolean)
      .join(process.platform === 'win32' ? ';' : ':')
  };

  // Keep write-tree's index cache and any new tree objects inside the temporary directory.
  copyFileSync(git('rev-parse', '--path-format=absolute', '--git-path', 'index').replace(/\n$/, ''), index);
  mkdirSync(objects);
  mkdirSync(cwd);

  function runGit(...args) {
    return execFileSync('git', ['--literal-pathspecs', ...args], { env, maxBuffer });
  }

  const tree = runGit('write-tree').toString('utf8').trim();
  const diff = (base, options, paths = []) => runGit('diff', ...options, base, tree, '--', ...paths);

  return { cwd, diff, read: file => runGit('cat-file', 'blob', `${tree}:${file}`) };
}

function adoptionRevision(snapshot) {
  const source = snapshot ? snapshot.read(adoptionPath) : readFileSync(adoptionPath);
  const revision = source.toString('utf8').trim();

  if (!/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('Anti-slop adoption revision must be a full Git commit SHA.');
  }

  try {
    if (git('merge-base', 'HEAD', revision).trim() !== revision) {
      throw new Error('divergent history');
    }
  } catch {
    throw new Error('Anti-slop adoption revision must exist and be an ancestor of HEAD. Fetch complete history.');
  }

  return revision;
}

function selectFiles(base, snapshot) {
  const files = new Set();
  const modified = new Map();

  function add(file, original, mode) {
    if (!script.test(file)) return;

    if (snapshot) {
      if (mode !== '100644' && mode !== '100755') return;

      const target = join(snapshot.cwd, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, snapshot.read(file), { flag: 'wx' });
    } else if (!existsSync(file) || !lstatSync(file).isFile()) {
      return;
    }

    files.add(file);

    if (original && script.test(original)) modified.set(file, original);
  }

  if (base) {
    const options = ['--raw', '-z', '--find-renames', '--diff-filter=AMRT'];

    const changes = snapshot
      ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(snapshot.diff(base, options))
      : git('diff', ...options, base, '--');

    const paths = changes.split('\0');

    for (let i = 0; i < paths.length - 1;) {
      const [, mode, , , status] = paths[i++].split(' ');
      const original = paths[i++];
      const renamed = status.startsWith('R');
      const file = renamed ? paths[i++] : original;

      add(file, renamed || status === 'M' ? original : undefined, mode);
    }
  } else {
    for (const file of git('ls-files', '-z').split('\0')) add(file);
  }

  if (!snapshot) {
    for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) add(file);
  }

  return { files, modified };
}

function changedLines(base, file, original, snapshot) {
  const options = [
    '--find-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--unified=0',
    '--inter-hunk-context=0'
  ];

  const paths = [original, file];

  const diff = snapshot
    ? snapshot.diff(base, [...options, '--text'], paths).toString('utf8')
    : git('diff', ...options, base, '--', ...paths);

  const ranges = [];
  const spacingRanges = [];

  for (const [, start, count = '1'] of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const from = Number(start);

    if (count === '0') {
      spacingRanges.push([from + 1, from + 1]);
    } else {
      const to = from + Number(count) - 1;
      ranges.push([from, to]);
      spacingRanges.push([from, to + 1]);
    }
  }

  return { ranges, spacingRanges };
}

function relevantDiagnostics(diagnostics, base, modified, snapshot) {
  const changes = new Map();

  return diagnostics.filter(({ code, filename, labels }) => {
    if (!modified.has(filename) || !labels?.length || !code) return true;

    if (!changes.has(filename)) {
      changes.set(filename, {
        ...changedLines(base, filename, modified.get(filename), snapshot),
        source: readFileSync(join(snapshot?.cwd ?? '.', filename))
      });
    }

    const { ranges, spacingRanges, source } = changes.get(filename);

    return labels.some(({ span: { line, offset, length } }) => {
      if (code === 'anti-slop(require-readable-spacing)') {
        // The following statement owns spacing after an inserted block or deleted blank line.
        return spacingRanges.some(([from, to]) => line >= from && line <= to);
      }

      const last =
        line +
        source
          .subarray(offset, offset + length)
          .toString()
          .split('\n').length -
        1;

      return ranges.some(([from, to]) => line <= to && last >= from);
    });
  });
}

function writeStagedConfig(cwd) {
  // Oxlint resolves ignore patterns from its config directory and plugins from their specifiers.
  const settings = JSON.parse(readFileSync(config, 'utf8'));

  for (const plugin of settings.jsPlugins) plugin.specifier = resolve(plugin.specifier);

  writeFileSync(join(cwd, config), JSON.stringify(settings), { flag: 'wx' });
}

function check(base, snapshot) {
  const { files, modified } = selectFiles(base, snapshot);

  if (!files.size) {
    console.log('Anti-slop: no JavaScript or TypeScript changes since adoption.');

    return;
  }

  if (snapshot) writeStagedConfig(snapshot.cwd);

  const result = spawnSync(
    process.execPath,
    [
      oxlint,
      '--config',
      config,
      '--quiet',
      '--threads=2',
      '--no-ignore=vcs',
      '--no-error-on-unmatched-pattern',
      '--format=json',
      '--',
      ...files
    ],
    { cwd: snapshot?.cwd, encoding: 'utf8', maxBuffer }
  );

  if (result.error) throw result.error;

  if (result.stderr) process.stderr.write(result.stderr);

  let report;

  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Oxlint failed (status ${result.status}): ${result.stdout.trim()}`);
  }

  if (result.status !== 0 && (result.status !== 1 || !report.diagnostics.length)) {
    throw new Error(`Oxlint failed (status ${result.status}).`);
  }

  const errors = relevantDiagnostics(report.diagnostics, base, modified, snapshot);

  for (const { filename, labels, code, message } of errors) {
    const span = labels?.[0]?.span;
    console.error(`${filename}:${span?.line ?? 1}:${span?.column ?? 1}  ${code ?? 'Oxlint'}  ${message}`);
  }

  const scope = base ? `fixed adoption ${base.slice(0, 10)}` : 'the full repository';
  console.log(`Anti-slop checked ${report.number_of_files} files against ${scope} and found ${errors.length} errors.`);

  if (errors.length) process.exitCode = 1;
}

function main() {
  const { values } = parseArgs({ options: { all: { type: 'boolean' }, staged: { type: 'boolean' } } });

  if (!values.staged) {
    check(values.all ? undefined : adoptionRevision());

    return;
  }

  if (values.all) throw new Error('Use either --staged or --all.');

  const directory = mkdtempSync(join(tmpdir(), 'sportslib-staged-lint-'));

  try {
    const snapshot = stagedSnapshot(directory);
    check(adoptionRevision(snapshot), snapshot);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
