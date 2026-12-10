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

test('the vendored loader keeps its two fetch call sites, and the page is what keeps them unused', () => {
  // The census row for this file is gone on purpose: the census only walks the scripts index.html loads, and the loader is now
  // injected on the first storage use instead. That removes the row, not the risk, so the two facts that make the risk small
  // are asserted here instead of resting on a baseline line that no longer exists.
  const loader = fs.readFileSync(path.join(ROOT, 'vendor/sqlite/sql-wasm.js'), 'utf8');
  const fetches = (loader.match(/fetch\(/g) || []).length;
  const xhr = (loader.match(/new XMLHttpRequest\(/g) || []).length;
  assert.equal(fetches, 2, 'the vendored loader has two fetch call sites; if vendoring changes that, this number moves');
  assert.equal(xhr, 0, 'the vendored loader builds no XMLHttpRequest; the identifier in the file is a feature test');
  const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(!page.includes('vendor/sqlite/sql-wasm.js'), 'the page must not load the loader directly, or a first visit pays for it again');
  const engine = fs.readFileSync(path.join(ROOT, 'packages/persistence/index.js'), 'utf8');
  assert.match(engine, /vendor\/sqlite\/sql-wasm\.js/, 'the only way in is the injection in the persistence module');
  assert.match(engine, /vendor\/sqlite\/sql-wasm-b64\.js/, 'and the asset it decodes is injected right after it');
});
