import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./check.mjs', import.meta.url));
const root = resolve(dirname(cli), '../..');
const clean = 'export const limit = 5;\n';
const violation = 'export const settings = enabled => ({ ...(enabled ? { limit: 5 } : {}) });\n';

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'sportslib-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  function write(file, source) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), source);
  }

  function commit() {
    git('add', '.');
    git('-c', 'core.hooksPath=/dev/null', 'commit', '--no-gpg-sign', '-qm', 'lint fixture');

    return git('rev-parse', 'HEAD');
  }

  function adopt() {
    const revision = commit();
    write('tools/oxlint/adoption-revision', revision + '\n');
    commit();

    return revision;
  }

  function lint(...args) {
    return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  }

  git('init', '-qb', 'main');
  git('config', 'user.email', 'tests@example.invalid');
  git('config', 'user.name', 'Lint test');
  const config = JSON.parse(readFileSync(join(root, 'oxlint.anti-slop.json'), 'utf8'));

  for (const plugin of config.jsPlugins) plugin.specifier = resolve(root, plugin.specifier);

  write('oxlint.anti-slop.json', JSON.stringify(config));
  write('.gitignore', 'ignored/\n');

  return { cwd, git, write, commit, adopt, lint };
}

test('all generic rules and the native companion remain errors with matching exact pins', () => {
  const config = JSON.parse(readFileSync(join(root, 'oxlint.anti-slop.json'), 'utf8'));
  const plugin = readFileSync(join(root, 'tools/oxlint/anti-slop/index.ts'), 'utf8');
  const names = [...plugin.matchAll(/"([a-z-]+)": \w+,/g)].map(match => 'anti-slop/' + match[1]);

  assert.equal(names.length, 18);
  assert.deepEqual(Object.keys(config.rules).sort(), [...names, 'oxc/no-accumulating-spread'].sort());

  for (const name of Object.keys(config.rules)) assert.equal(config.rules[name], 'error');

  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version = manifest.devDependencies.oxlint;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.devDependencies['@oxlint/plugins'], version);
});

test('legacy findings remain visible in the full audit and fail when their lines change, including renames', t => {
  const { git, write, adopt, lint } = checkout(t);
  const old = 'src/old name.ts';
  const file = 'src/new name.ts';
  write(old, violation + '\n' + clean);
  write('src/deleted.ts', violation);
  adopt();
  assert.equal(lint().status, 0);
  const audit = lint('--all');
  assert.equal(audit.status, 1);
  assert.match(audit.stderr, /src\/old name.ts:1:.*no-conditional-empty-object-spread/);
  git('mv', old, file);
  git('rm', 'src/deleted.ts');
  write(file, violation + '\n' + clean.replace('5', '7'));
  const unrelated = lint();
  assert.equal(unrelated.status, 0, unrelated.stderr);
  write(file, violation.replace('5', '6') + '\n' + clean);
  const changed = lint();
  assert.equal(changed.status, 1);
  assert.match(changed.stderr, /src\/new name.ts:1:.*no-conditional-empty-object-spread/);
});

test('committed, staged, unstaged, untracked and hidden owned source are covered', t => {
  const { git, write, commit, adopt, lint } = checkout(t);
  write('src/existing.ts', clean);
  adopt();
  write('src/committed.ts', violation);
  commit();
  write('src/staged.ts', violation);
  git('add', 'src/staged.ts');
  write('src/existing.ts', violation);
  write('scripts/untracked.mjs', violation);
  write('.owned/hidden.ts', violation);
  const result = lint();
  assert.equal(result.status, 1, result.stderr);

  for (const file of [
    'src/committed.ts',
    'src/staged.ts',
    'src/existing.ts',
    'scripts/untracked.mjs',
    '.owned/hidden.ts'
  ]) {
    assert.ok(result.stderr.includes(file + ':1:'), result.stderr);
  }
});

test('staged mode selects regular source paths from the index', t => {
  const { cwd, git, write, adopt, lint } = checkout(t);
  write('src/removed.ts', clean);
  adopt();
  git('rm', 'src/removed.ts');
  write('src/staged name.ts', clean);
  write('lib/generated.ts', clean);
  symlinkSync('staged name.ts', join(cwd, 'src/linked.ts'));
  git('add', 'src/staged name.ts', 'lib/generated.ts', 'src/linked.ts');
  rmSync(join(cwd, 'src/staged name.ts'));
  write('src/removed.ts', clean);
  write('src/untracked.ts', clean);

  const result = lint('--staged');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /checked 1 files/);
});

test('staged bytes and line ranges agree after a rename and unrelated working-tree edits', t => {
  const { cwd, git, write, adopt, lint } = checkout(t);
  const old = 'src/old name.mjs';
  const file = 'src/new name.mjs';

  const source =
    'export function run(enabled) {\n  record();\n  reportCompletion();\n}\n\n' +
    'export const limit = 5;\nexport function calculate() {\n  return 5;\n}\n';

  write(old, source);
  const revision = adopt();
  git('mv', old, file);
  const staged = source.replace('  record();', '  if (enabled) {\n    prepare();\n  }\n  record();');
  write(file, staged);
  git('add', file);
  assert.match(git('diff', '--cached', '--name-status', '--find-renames', revision), /^R\d+\t/);

  const before = lint('--staged');
  assert.equal(before.status, 1);
  assert.match(before.stderr, /src\/new name.mjs:5:.*require-readable-spacing/);
  assert.equal(before.stderr.trim().split('\n').length, 1, before.stderr);
  assert.ok(before.stdout.includes(revision.slice(0, 10)), before.stdout);

  const working = '// Local note\n\n' + staged;
  write(file, working);
  write('src/another.mjs', clean);
  const index = readFileSync(join(cwd, '.git/index'));
  const after = lint('--staged');

  assert.equal(after.status, before.status);
  assert.equal(after.stdout, before.stdout);
  assert.equal(after.stderr, before.stderr);
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index);
  assert.equal(git('show', `:${file}`), staged.trimEnd());
  assert.equal(readFileSync(join(cwd, file), 'utf8'), working);
});

test('staged mode fails closed when the index cannot be read', t => {
  const { cwd, adopt, lint } = checkout(t);
  adopt();
  rmSync(join(cwd, '.git/index'));
  const missing = lint('--staged');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ENOENT/);
});

test('staged mode fails closed on an unresolved index', t => {
  const { cwd, git, write, commit, adopt, lint } = checkout(t);
  const file = 'src/existing.ts';
  write(file, clean);
  adopt();
  git('checkout', '-qb', 'side');
  write(file, clean.replace('5', '6'));
  commit();
  git('checkout', '-q', 'main');
  write(file, clean.replace('5', '7'));
  commit();
  const merge = spawnSync('git', ['merge', 'side'], { cwd, encoding: 'utf8' });
  assert.equal(merge.status, 1, merge.stderr);
  assert.match(git('ls-files', '--unmerged'), /src\/existing.ts/);
  const index = readFileSync(join(cwd, '.git/index'));

  const result = lint('--staged');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /write-tree/);
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index);
});

test('tracked source cannot be hidden by local Git excludes', t => {
  const { cwd, write, adopt, lint } = checkout(t);
  write('src/tracked.ts', clean);
  adopt();
  write('src/tracked.ts', violation);
  writeFileSync(join(cwd, '.git/info/exclude'), 'src/tracked.ts\n');
  const result = lint();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/tracked.ts:1:.*no-conditional-empty-object-spread/);
});

test('generated, vendor, agent and untracked Git-ignored files stay excluded', t => {
  const { cwd, write, adopt, lint } = checkout(t);
  adopt();

  for (const file of [
    'lib/generated.ts',
    'out-tsc/generated.ts',
    'site/generated.js',
    'coverage/generated.js',
    'samples/example.ts',
    'tools/oxlint/anti-slop/example.ts',
    '.agent/skills/example.ts',
    '.agents/example.ts',
    '.codex/example.ts',
    'ignored/example.ts'
  ]) {
    write(file, violation);
  }

  write('outside.txt', violation);
  symlinkSync(join(cwd, 'outside.txt'), join(cwd, 'linked.ts'));
  const result = lint();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lint('--all').status, 0);
});

test('the fixed adoption baseline covers earlier branch commits after remote tips advance', t => {
  const { git, write, commit, adopt, lint } = checkout(t);
  const revision = adopt();
  write('src/committed.ts', violation);
  commit();
  write('notes.txt', 'A later commit does not hide the earlier finding.\n');
  commit();
  const before = lint();
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-qb', 'develop');
  const after = lint();
  assert.equal(before.status, 1);
  assert.equal(after.status, 1);
  assert.equal(before.stdout, after.stdout);
  assert.equal(before.stderr, after.stderr);
  assert.ok(after.stdout.includes(revision.slice(0, 10)), after.stdout);
});

test('changes inside multiline findings are checked', t => {
  const { write, adopt, lint } = checkout(t);
  const file = 'src/multiline.ts';
  const source = violation.replace('limit: 5', '\n  limit: 5,\n');
  write(file, source);
  adopt();
  write(file, source.replace('5', '7'));
  const result = lint();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/multiline.ts:1:.*no-conditional-empty-object-spread/);
});

test('spacing checks the unchanged statement following an inserted block', t => {
  const { write, adopt, lint } = checkout(t);
  const file = 'src/spacing.mjs';
  write(file, 'export function run(enabled) {\n  record();\n}\n');
  adopt();
  const block = '  if (enabled) {\n    prepare();\n  }\n';
  write(file, 'export function run(enabled) {\n' + block + '  record();\n}\n');
  const result = lint();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /src\/spacing.mjs:5:.*require-readable-spacing/);
  write(file, 'export function run(enabled) {\n' + block + '\n  record();\n}\n');
  assert.equal(lint().status, 0);
});

test('spacing checks deletion boundaries without exposing unchanged non-spacing findings', t => {
  const { write, adopt, lint } = checkout(t);
  const file = 'src/spacing.mjs';
  const source = 'export function run(enabled) {\n  if (enabled) {\n    prepare();\n  }\n\n  record();\n}\n';
  write(file, source);
  write('src/legacy.ts', 'export const removed = 1;\n' + violation);
  adopt();
  write(file, source.replace('\n\n  record()', '\n  record()'));
  write('src/legacy.ts', violation);
  const result = lint();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /src\/spacing.mjs:5:.*require-readable-spacing/);
  assert.doesNotMatch(result.stderr, /src\/legacy.ts:/);
});

test('a change inside a declaration does not expose its old spacing finding', t => {
  const { write, adopt, lint } = checkout(t);
  const file = 'src/legacy.mjs';
  const source = 'export const limit = 5;\nexport function calculate() {\n  return 5;\n}\n';
  write(file, source);
  adopt();
  assert.match(lint('--all').stderr, /src\/legacy.mjs:2:.*require-readable-spacing/);
  write(file, source.replace('return 5', 'return 7'));
  const result = lint();
  assert.equal(result.status, 0, result.stderr);
});

test('missing, malformed and divergent adoption history fail closed', t => {
  const { cwd, git, write, commit, adopt, lint } = checkout(t);
  const revision = adopt();
  rmSync(join(cwd, 'tools/oxlint/adoption-revision'));
  assert.equal(lint().status, 1);
  write('tools/oxlint/adoption-revision', 'not-a-commit\n');
  assert.match(lint().stderr, /must be a full Git commit SHA/);
  write('tools/oxlint/adoption-revision', 'a'.repeat(40) + '\n');
  assert.match(lint().stderr, /must exist and be an ancestor/);
  git('checkout', '--', 'tools/oxlint/adoption-revision');
  git('checkout', '-qb', 'side', revision);
  write('side.txt', 'A divergent branch cannot be the baseline.\n');
  const side = commit();
  git('checkout', '-q', 'main');
  write('tools/oxlint/adoption-revision', side + '\n');
  assert.match(lint().stderr, /must exist and be an ancestor/);
});

test('syntax failures and invalid plugin configuration cannot be hidden as legacy', t => {
  const { write, adopt, lint } = checkout(t);
  write('src/existing.ts', clean);
  adopt();
  write('src/existing.ts', 'export const = ;\n');
  const syntax = lint();
  assert.equal(syntax.status, 1);
  assert.match(syntax.stderr, /src\/existing.ts:/);
  write('src/existing.ts', clean.replace('5', '6'));
  write('oxlint.anti-slop.json', '{"jsPlugins":[{"name":"missing","specifier":"./missing.ts"}]}');
  const plugin = lint();
  assert.equal(plugin.status, 1);
  assert.match(plugin.stderr, /missing/);
});
