// P8 slice 2: the census route's other half (ADR-P8-08 §2). The vendored loader carries 2 fetch( and 2 XMLHttpRequest calls, and
// the census baselines them rather than hiding them. What makes that baseline honest is that OUR code never lets the loader use
// them: every call into it passes `wasmBinary`, which is the parameter that makes it skip its own fetch.
//
// A static check, on purpose: the alternative is a browser probe that would pass whether or not a future edit dropped the
// parameter, because the asset is also loadable by path.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SOURCES = ['packages/persistence/index.js', 'packages/persistence/lock.js', 'packages/persistence/migrate.js'];

test('the only call into the sql.js loader passes wasmBinary', () => {
  const calls = [];
  for (const rel of SOURCES) {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const m of text.matchAll(/initSqlJs\s*\(([^)]*)\)/g)) calls.push({ rel, args: m[1] });
  }
  assert.ok(calls.length > 0, 'the loader is called somewhere');
  for (const call of calls) {
    assert.match(call.args, /wasmBinary/, `${call.rel}: initSqlJs must be called with wasmBinary, or the loader fetches the wasm itself and the census baseline is describing an execution we do not have`);
  }
});

test('the asset the page decodes is the pinned base64, not a path the loader would fetch', () => {
  const text = fs.readFileSync(path.join(ROOT, 'packages/persistence/index.js'), 'utf8');
  assert.match(text, /__forgeSqliteWasmBase64/, 'the engine reads the base64 asset the pin controls');
  assert.doesNotMatch(text, /locateFile\s*:/, 'nothing points the loader at a URL to fetch');
});
