import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, tokenize } from '../../packages/project-intelligence/index-builder.js';
import { extract } from '../../packages/project-intelligence/parsers/js.js';
import { sha256 } from '../helpers/memory-fs.js';

const F = (path, text) => ({ path, text, hash: sha256(text), ext: '.js' });

test('js parser extracts symbols, imports and exports with lines', () => {
  const r = extract("import { a, b as c } from './x.js';\nexport function run() {}\nconst k = () => 1;\nexport class Box {}\nexport { k };\n");
  assert.deepEqual(r.imports, [{ specifier: './x.js', line: 1, names: ['a', 'b'] }]);
  assert.deepEqual(r.symbols.map((s) => [s.name, s.kind, s.line, s.exported]), [['run', 'function', 2, true], ['k', 'function', 3, false], ['Box', 'class', 4, true]]);
  assert.deepEqual(r.exports, ['Box', 'k', 'run']);
});

test('tokenize splits camelCase and punctuation', () => {
  assert.deepEqual(tokenize('parseToolCalls_v2'), ['parse', 'tool', 'calls', 'v2']);
});

test('dependency graph resolves relative imports and ignores packages', () => {
  const idx = buildIndex([
    F('src/a.js', "import { b } from './b.js';\nimport x from 'react';\nexport const a = 1;"),
    F('src/b.js', "import './util';\nexport const b = 2;"),
    F('src/util.js', 'export const u = 3;'),
  ]);
  assert.deepEqual(idx.importsOf('src/a.js'), ['src/b.js']);
  assert.deepEqual(idx.importsOf('src/b.js'), ['src/util.js']);
  assert.deepEqual(idx.importersOf('src/util.js'), ['src/b.js']);
  assert.equal(idx.stats.edges, 3);
  assert.equal(idx.stats.resolvedEdges, 2);
});

test('search returns path/line/hash references within the context budget', () => {
  const files = [
    F('auth/login.js', 'export function loginUser(name) {\n  return checkPassword(name);\n}'),
    F('ui/button.js', 'export function renderButton() { return 1; }'),
    F('db/store.js', 'export function saveRecord() {}'),
  ];
  const idx = buildIndex(files);
  const r = idx.search('login user password', { limit: 2, budgetChars: 200 });
  assert.equal(r.hits[0].path, 'auth/login.js');
  assert.equal(r.hits[0].hash, files[0].hash);
  assert.equal(r.hits[0].line >= 1, true);
  assert.equal(r.usedChars <= 200, true);
  assert.equal(idx.verify('auth/login.js', files[0].hash), true);
  assert.equal(idx.verify('auth/login.js', 'stale'), false);
  assert.equal(idx.search('zzzznotthere').hits.length, 0);
});
