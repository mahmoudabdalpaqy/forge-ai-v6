// tests/characterization/storage-single-writer.test.js
// The storage wrapper now has one place where a project key is written, and both writers go through it. These tests pin the two
// things that matter about that: a write reaches localStorage exactly once, and an unchanged value is skipped instead of paying for a
// synchronous multi-MB write. They also pin that the skip is decided on the bytes, not on which writer was used, because a JSON write
// and a text write of the same bytes are the same write.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load() {
  const ctx = { console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync('core/forge-bus.js', 'utf8'), ctx);
  const store = new Map();
  const writes = [];
  ctx.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { writes.push([k, String(v)]); store.set(k, String(v)); },
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
  vm.runInNewContext(fs.readFileSync('core/forge-storage.js', 'utf8'), ctx);
  return { ctx, store, writes };
}

test('writeJson reaches localStorage once and skips an unchanged value', () => {
  const { ctx, store, writes } = load();
  assert.equal(ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' }), true);
  assert.equal(writes.length, 1);
  assert.equal(store.get('forge.cfg'), '{"theme":"dark"}');
  assert.equal(ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' }), true);
  assert.equal(writes.length, 1, 'the same bytes are not written twice');
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'light' });
  assert.equal(writes.length, 2, 'a changed value is written');
});

test('writeText reaches localStorage once and skips an unchanged value', () => {
  const { ctx, store, writes } = load();
  assert.equal(ctx.Forge.storage.writeText('forge.mem', 'remember this'), true);
  assert.equal(writes.length, 1);
  assert.equal(store.get('forge.mem'), 'remember this');
  ctx.Forge.storage.writeText('forge.mem', 'remember this');
  assert.equal(writes.length, 1);
});

test('the skip is decided on the bytes, not on which writer was used', () => {
  const { ctx, writes } = load();
  // A JSON write of {"a":1} and a text write of the same bytes are the same write, whichever writer asks.
  ctx.Forge.storage.writeJson('forge.cfg', { a: 1 });
  ctx.Forge.storage.writeText('forge.cfg', '{"a":1}');
  assert.equal(writes.length, 1, 'the second write was the same bytes and was skipped');
  assert.equal(writes[0][1], '{"a":1}');
  // Different bytes are a different write, even for the same key.
  ctx.Forge.storage.writeText('forge.cfg', '{"a":2}');
  assert.equal(writes.length, 2);
});

test('a write that throws is reported, not swallowed, and says which key', () => {
  const { ctx } = load();
  const recorded = [];
  ctx.Forge.errors = { record: (err, code, meta) => recorded.push({ code, meta }) };
  ctx.localStorage.setItem = () => { throw new Error('quota'); };
  assert.equal(ctx.Forge.storage.writeJson('forge.files', { 'a.js': '1' }), false);
  assert.equal(ctx.Forge.storage.writeText('forge.mem', 'x'), false);
  assert.equal(recorded.length, 2);
  assert.equal(recorded[0].code, 'STORAGE_WRITE_ERROR');
  assert.equal(recorded[0].meta.key, 'forge.files');
  assert.equal(recorded[1].meta.key, 'forge.mem');
});
