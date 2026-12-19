import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const oxlint = fileURLToPath(new URL('bin/oxlint', import.meta.resolve('oxlint/package.json')));
const config = 'oxlint.anti-slop.json';
const maxBuffer = 64 * 1024 * 1024;
const script = /\.(?:[cm]?[jt]s|[jt]sx)$/i;

function git(...args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', maxBuffer });
}

function adoptionRevision() {
  const revision = readFileSync('tools/oxlint/adoption-revision', 'utf8').trim();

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

function selectFiles(base) {
  const files = new Set();
  const modified = new Map();

  function add(file, original) {
    if (!script.test(file) || !existsSync(file) || !lstatSync(file).isFile()) return;

    files.add(file);

    if (original && script.test(original)) modified.set(file, original);
  }

  if (base) {
    const paths = git('diff', '--name-status', '-z', '--find-renames', '--diff-filter=AMRT', base, '--').split('\0');

    for (let i = 0; i < paths.length - 1;) {
      const status = paths[i++];
      const original = paths[i++];
      const renamed = status.startsWith('R');
      const file = renamed ? paths[i++] : original;

      add(file, renamed || status === 'M' ? original : undefined);
    }
  } else {
    for (const file of git('ls-files', '-z').split('\0')) add(file);
  }

  for (const file of git('ls-files', '--others', '--exclude-standard', '-z').split('\0')) add(file);

  return { files, modified };
}

function changedLines(base, file, original) {
  const diff = git(
    'diff',
    '--find-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--unified=0',
    '--inter-hunk-context=0',
    base,
    '--',
    original,
    file
  );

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

function relevantDiagnostics(diagnostics, base, modified) {
  const changes = new Map();

  return diagnostics.filter(({ code, filename, labels }) => {
    if (!modified.has(filename) || !labels?.length || !code) return true;

    if (!changes.has(filename)) {
      changes.set(filename, {
        ...changedLines(base, filename, modified.get(filename)),
        source: readFileSync(filename)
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

function main() {
  const { values } = parseArgs({ options: { all: { type: 'boolean', default: false } } });
  const base = values.all ? undefined : adoptionRevision();
  const { files, modified } = selectFiles(base);

  if (!files.size) {
    console.log('Anti-slop: no JavaScript or TypeScript changes since adoption.');

    return;
  }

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
    { encoding: 'utf8', maxBuffer }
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

  const errors = relevantDiagnostics(report.diagnostics, base, modified);

  for (const { filename, labels, code, message } of errors) {
    const span = labels?.[0]?.span;
    console.error(`${filename}:${span?.line ?? 1}:${span?.column ?? 1}  ${code ?? 'Oxlint'}  ${message}`);
  }

  const scope = base ? `fixed adoption ${base.slice(0, 10)}` : 'the full repository';
  console.log(`Anti-slop checked ${report.number_of_files} files against ${scope} and found ${errors.length} errors.`);

  if (errors.length) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
