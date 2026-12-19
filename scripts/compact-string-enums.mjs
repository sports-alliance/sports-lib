import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

function unparenthesized(expression) {
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;

  return expression;
}

function isIdentifier(expression, name) {
  return ts.isIdentifier(expression) && expression.text === name;
}

// TypeScript initializes an ESM enum with E || (E = {}) and a CommonJS export
// with E || (exports.E = E = {}). Retain this initializer and its export semantics.
function isEnumInitializer(argument, name) {
  const expression = unparenthesized(argument);

  if (
    !ts.isBinaryExpression(expression) ||
    expression.operatorToken.kind !== ts.SyntaxKind.BarBarToken ||
    !isIdentifier(expression.left, name)
  )
    return false;
  let assignment = unparenthesized(expression.right);
  let initializesEnum = false;

  while (ts.isBinaryExpression(assignment) && assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (isIdentifier(assignment.left, name)) initializesEnum = true;
    else if (
      !ts.isPropertyAccessExpression(assignment.left) ||
      !isIdentifier(assignment.left.expression, 'exports') ||
      assignment.left.name.text !== name
    )
      return false;
    assignment = unparenthesized(assignment.right);
  }

  return initializesEnum && ts.isObjectLiteralExpression(assignment) && assignment.properties.length === 0;
}

function stringEnumFunction(statement, preceding) {
  if (
    !ts.isExpressionStatement(statement) ||
    !ts.isCallExpression(statement.expression) ||
    !preceding ||
    !ts.isVariableStatement(preceding)
  )
    return undefined;
  const call = statement.expression;
  const fn = unparenthesized(call.expression);
  const declarations = preceding.declarationList.declarations;

  if (
    !ts.isFunctionExpression(fn) ||
    fn.parameters.length !== 1 ||
    call.arguments.length !== 1 ||
    declarations.length !== 1 ||
    declarations[0].initializer ||
    preceding.declarationList.flags & ts.NodeFlags.BlockScoped
  )
    return undefined;
  const parameter = fn.parameters[0].name;

  if (
    !ts.isIdentifier(parameter) ||
    !isIdentifier(declarations[0].name, parameter.text) ||
    !isEnumInitializer(call.arguments[0], parameter.text)
  )
    return undefined;

  return fn;
}

function stringEnumRows(fn) {
  const name = fn.parameters[0].name.getText();
  const rows = [];
  let estimatedAssignmentBytes = 0;

  for (const statement of fn.body.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return undefined;
    const { left, operatorToken, right } = statement.expression;

    if (
      operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isElementAccessExpression(left) ||
      !isIdentifier(left.expression, name) ||
      !ts.isStringLiteral(left.argumentExpression) ||
      !ts.isStringLiteral(right)
    )
      return undefined;
    const key = left.argumentExpression.text;
    const value = right.text;
    const previous = rows[rows.length - 1];
    // String keys can never equal the numeric marker. This avoids repeating a
    // canonical name when its spelling is also an enum member name.
    const encodedKey = key === value ? 0 : key;

    if (previous?.[0] === value) previous.push(encodedKey);
    else rows.push([value, encodedKey]);
    // Estimate a minified assignment with a one-character enum variable, allowing
    // dot notation for identifiers. Only compact when the reduction is material.
    const propertyBytes = /^[A-Za-z_$][\w$]*$/.test(key) ? key.length + 1 : JSON.stringify(key).length + 2;
    estimatedAssignmentBytes += propertyBytes + JSON.stringify(value).length + 3;
  }

  return { name, rows, estimatedAssignmentBytes };
}

function literalRow(row) {
  // ES2015 does not accept unescaped line separators inside string literals.
  return JSON.stringify(row)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function compactBody(fn) {
  const result = stringEnumRows(fn);

  if (!result) return undefined;
  const { name, rows, estimatedAssignmentBytes } = result;
  // Avoid shadowing the enum parameter in this generated function.
  const row = name === 'row' ? 'enumRow' : 'row';
  const index = name === 'index' ? 'enumIndex' : 'index';
  const parts = name === 'parts' ? 'enumParts' : 'parts';
  const serialized = JSON.stringify(rows);

  if (estimatedAssignmentBytes - serialized.length < 512) return undefined;

  // A separator absent from all member names and values permits compact rows.
  // The empty alias represents the canonical key; a real empty key requires
  // the array form below to preserve its meaning.
  const keys = rows.flatMap(values => values.slice(1));

  const separator = ['|', '~', '^', ';'].find(candidate =>
    rows.every(values => values.every(value => value === 0 || !value.includes(candidate)))
  );

  if (separator && !keys.includes('')) {
    const joined = rows.map(([value, ...aliases]) =>
      [value, ...aliases.map(alias => (alias === 0 ? '' : alias))].join(separator)
    );

    if (JSON.stringify(joined).length < serialized.length) {
      return `{\n    for (const ${row} of [\n${joined.map(values => `        ${literalRow(values)}`).join(',\n')}\n    ]) {\n        const ${parts} = ${row}.split(${JSON.stringify(separator)});\n        for (let ${index} = 1; ${index} < ${parts}.length; ${index}++) {\n            ${name}[${parts}[${index}] === '' ? ${parts}[0] : ${parts}[${index}]] = ${parts}[0];\n        }\n    }\n}`;
    }
  }

  return `{\n    for (const ${row} of [\n${rows.map(values => `        ${literalRow(values)}`).join(',\n')}\n    ]) {\n        for (let ${index} = 1; ${index} < ${row}.length; ${index}++) {\n            ${name}[${row}[${index}] === 0 ? ${row}[0] : ${row}[${index}]] = ${row}[0];\n        }\n    }\n}`;
}

/** Compact only compiler-emitted, literal string enums. Assignment order, key
 * strings, values, JS property semantics and TypeScript declarations are kept. */
export function compactStringEnums(sourceText) {
  if (!sourceText.includes('(function (')) return sourceText;
  const source = ts.createSourceFile('emitted.js', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const replacements = [];

  for (let index = 1; index < source.statements.length; index++) {
    const fn = stringEnumFunction(source.statements[index], source.statements[index - 1]);

    if (!fn) continue;
    const body = compactBody(fn);

    if (body) replacements.push({ start: fn.body.getStart(source), end: fn.body.end, body });
  }

  for (const replacement of replacements.reverse()) {
    sourceText = sourceText.slice(0, replacement.start) + replacement.body + sourceText.slice(replacement.end);
  }

  return sourceText;
}

async function compactDirectory(directory) {
  let count = 0;
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const file = path.join(directory, entry.name);

    if (entry.isDirectory()) count += await compactDirectory(file);
    else if (entry.isFile() && file.endsWith('.js')) {
      const source = await readFile(file, 'utf8');
      const compact = compactStringEnums(source);

      if (compact !== source) {
        await writeFile(file, compact, 'utf8');
        count++;
      }
    }
  }

  return count;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const directory = process.argv[2];

  if (!directory) throw new Error('Provide the emitted JavaScript directory');
  const count = await compactDirectory(path.resolve(directory));
  console.log(`Compacted literal string enums in ${count} modules.`);
}
