import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { compactStringEnums } from './compact-string-enums.mjs';

const members = Array.from({ length: 96 }, (_, index) => {
  const value = `Canonical category ${Math.floor(index / 8)}`;
  const key = index % 8 === 0 ? value : `Alias ${index}`;

  return `${JSON.stringify(key)} = ${JSON.stringify(value)}`;
});

const enumSource = `export enum Categories { ${members.join(',')}, ${JSON.stringify('line\u2028separator')} = ${JSON.stringify('value\u2029separator')}, '__proto__' = 'ordinary string' }`;

function commonJsExports(source) {
  const context = { exports: {} };
  vm.runInNewContext(source, context);

  return context.exports;
}

function enumEntriesAndDescriptors(value) {
  return Object.entries(value).map(([key, member]) => [key, member, Object.getOwnPropertyDescriptor(value, key)]);
}

for (const module of [ts.ModuleKind.CommonJS, ts.ModuleKind.ES2020]) {
  test(`retains literal enum values, order and descriptors for ${ts.ModuleKind[module]}`, async () => {
    const emitted = ts.transpileModule(enumSource, {
      compilerOptions: { module, target: ts.ScriptTarget.ES2020 }
    }).outputText;

    const compact = compactStringEnums(emitted);
    assert.ok(compact.length < emitted.length);
    assert.notEqual(compact, emitted);

    const load = async source =>
      module === ts.ModuleKind.CommonJS
        ? commonJsExports(source)
        : import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

    const original = (await load(emitted)).Categories;
    const rewritten = (await load(compact)).Categories;
    assert.deepEqual(enumEntriesAndDescriptors(rewritten), enumEntriesAndDescriptors(original));
  });
}

test('retains numeric, mixed and computed enum initializers without rewriting', () => {
  const source = `export enum Numbered { A, B, C = 8 }\nexport enum Mixed { ${members.join(',')}, Numeric = 7 }\nexport enum Computed { ${members.join(',')}, A = Math.random() }`;

  const emitted = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;

  assert.equal(compactStringEnums(emitted), emitted);
});

test('does not rewrite an unrelated immediately invoked function', () => {
  const code = `var Other; (function (Other) { ${members
    .map(member => {
      const [key, value] = member.split(' = ');

      return `Other[${key}] = ${value};`;
    })
    .join(' ')} })(Other = {});`;

  assert.equal(compactStringEnums(code), code);
});

test('handles real empty names and keys containing all supported separators via the array form', () => {
  const source = `${enumSource.replace(/}$/, '')}, '' = 'not the canonical key', '|~^;' = 'separator key' }`;

  const emitted = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;

  const compact = compactStringEnums(emitted);
  assert.notEqual(compact, emitted);
  assert.deepEqual(
    enumEntriesAndDescriptors(commonJsExports(compact).Categories),
    enumEntriesAndDescriptors(commonJsExports(emitted).Categories)
  );
});
