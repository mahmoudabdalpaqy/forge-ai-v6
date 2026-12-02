// P8 slice 2: the census route's other half (ADR-P8-08 §2). The vendored loader carries 2 `fetch(` call sites and NO
// `new XMLHttpRequest(` - the identifier appears twice in the file, but as a feature test, not as a call site, which is why the
// census row is `callsite vendor/sqlite/sql-wasm.js fetch 2` and nothing else. The review's "2 fetch + 2 XHR" counted the
// identifier. What makes the baseline honest is that OUR code never lets the loader use those fetch sites: every call into it
// passes `wasmBinary`, the parameter that makes it skip its own fetch.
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

test('the census row for the vendored loader matches what the file actually contains', () => {
  // The row is a claim about this file, so the file gets to check it. If a future vendoring changes the call sites, this fails
  // with the number to put in the baseline rather than leaving a row that describes a loader we no longer ship.
  const loader = fs.readFileSync(path.join(ROOT, 'vendor/sqlite/sql-wasm.js'), 'utf8');
  const fetches = (loader.match(/fetch\(/g) || []).length;
  const xhr = (loader.match(/new XMLHttpRequest\(/g) || []).length;
  const baseline = fs.readFileSync(path.join(ROOT, 'tests/architecture/execution-surface-baseline.txt'), 'utf8');
  assert.equal(fetches, 2, 'the vendored loader has two fetch call sites; update the census baseline if this changed');
  assert.equal(xhr, 0, 'the vendored loader builds no XMLHttpRequest; the identifier in the file is a feature test');
  assert.match(baseline, /^callsite vendor\/sqlite\/sql-wasm\.js fetch 2$/m, 'the baseline carries exactly this row');
});
