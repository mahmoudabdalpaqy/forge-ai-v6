// tests/persistence/dual-write.test.js
// One test per dual-written key, asserting the thing the design asks for: a write through the raw path is visible to the store.
// The raw path is the one that exists today (a V5 reader reads the key directly), so it is the one that must not be able to
// write something the repository never sees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDualWriter } from '../../packages/persistence/dual-write.js';
import { DUAL_WRITTEN } from '../../packages/persistence/import-v5.js';

function storageOf(entries = {}) {
  const map = new Map(Object.entries(entries));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: (k) => { map.delete(k); } };
}

for (const key of DUAL_WRITTEN) {
  test(`a write through the raw path for ${key} is visible to the store on the next read`, () => {
    const raw = storageOf();
    const store = storageOf();
    const writer = createDualWriter({ raw, store });
    raw.setItem(key, '{"from":"v5"}');
    assert.equal(store.getItem(key), null, 'the store does not have it yet');
    assert.equal(writer.read(key), '{"from":"v5"}');
    assert.equal(store.getItem(key), '{"from":"v5"}', 'the read carried it into the repository');
  });

  test(`a write through the writer for ${key} lands on both sides`, () => {
    const raw = storageOf();
    const store = storageOf();
    const writer = createDualWriter({ raw, store });
    assert.deepEqual(writer.write(key, '{"n":1}'), { key, ok: true, raw: true, store: true });
    assert.equal(raw.getItem(key), '{"n":1}');
    assert.equal(store.getItem(key), '{"n":1}');
  });
}

test('a key that is not dual-written is refused rather than silently written to both', () => {
  const writer = createDualWriter({ raw: storageOf(), store: storageOf() });
  assert.throws(() => writer.write('forge.cfg', '{}'), /not a dual-written key/);
});

test('a repository failure does not claim both sides landed, and the raw write stands', () => {
  const raw = storageOf();
  const store = { ...storageOf(), setItem: () => { throw new Error('repository refused'); } };
  const writer = createDualWriter({ raw, store });
  const result = writer.write('forge.mem', 'note');
  assert.equal(result.ok, false);
  assert.equal(result.raw, true);
  assert.equal(result.store, false);
  assert.match(result.error, /repository refused/);
  assert.equal(raw.getItem('forge.mem'), 'note', 'the V5 reader still sees the new value');
});

test('removing a key removes it from both sides, so neither keeps what the other dropped', () => {
  const raw = storageOf({ 'forge.mem': 'note' });
  const store = storageOf({ 'forge.mem': 'note' });
  const writer = createDualWriter({ raw, store });
  writer.remove('forge.mem');
  assert.equal(raw.getItem('forge.mem'), null);
  assert.equal(store.getItem('forge.mem'), null);
});

test('a remove whose repository side throws reports a partial result instead of throwing after the raw side is gone', () => {
  const raw = storageOf({ 'forge.mem': 'note' });
  const store = { ...storageOf({ 'forge.mem': 'note' }), removeItem: () => { throw new Error('repository refused'); } };
  const writer = createDualWriter({ raw, store });
  const result = writer.remove('forge.mem');
  assert.equal(result.ok, false);
  assert.equal(result.raw, true);
  assert.equal(result.store, false);
  assert.match(result.error, /repository refused/);
  assert.equal(raw.getItem('forge.mem'), null, 'the raw side did go, and the result says so rather than claiming both');
});

test('a read returns the value it holds even when its repair cannot be made, and the divergence is counted', () => {
  const raw = storageOf({ 'forge.mem': 'note' });
  const store = { ...storageOf(), setItem: () => { throw new Error('repository is full'); } };
  const writer = createDualWriter({ raw, store });
  assert.equal(writer.read('forge.mem'), 'note', 'the value is returned, not withheld because the repair failed');
  assert.equal(writer.stats().divergences, 1);
  assert.match(writer.stats().last.error, /repository is full/);
});
