// tests/characterization/storage-mirror.test.js
// The durable copy catching up after a save. What matters is the order and the failure behaviour: raw is written and the save is
// already done before the store is touched, a store that is absent or slow costs nothing, and the marker is refreshed only when the
// store came back holding exactly what was written. A marker refreshed over a store that did not take the write would verify a
// project the store does not have.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(store) {
  const ctx = { console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.runInNewContext(fs.readFileSync('core/forge-bus.js', 'utf8'), ctx);
  const data = new Map();
  ctx.localStorage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
  vm.runInNewContext(fs.readFileSync('core/forge-storage.js', 'utf8'), ctx);
  if (store) ctx.ForgeKeyStore = store;
  return { ctx, data };
}

const settle = () => new Promise((r) => setTimeout(r, 20));
const markerFor = (keys) => JSON.stringify({ at: 1, keys, checksums: Object.fromEntries(keys.map((k) => [k, 'stale'])) });

function memoryStore(overrides = {}) {
  const map = new Map();
  return {
    available: true,
    map,
    set: async (k, v) => { map.set(k, v); },
    get: async (k) => (map.has(k) ? map.get(k) : null),
    ...overrides,
  };
}

test('a save writes raw first, then the store, and refreshes the marker with the new checksum', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  assert.equal(data.get('forge.cfg'), '{"theme":"dark"}', 'raw is written before anything else happens');
  await settle();
  assert.equal(store.map.get('forge.cfg'), '{"theme":"dark"}', 'the store caught up');
  const marker = JSON.parse(data.get('forge.import.done'));
  assert.notEqual(marker.checksums['forge.cfg'], 'stale', 'the marker describes the project as it is now');
});

test('a save is not delayed and does not fail when the store is absent', async () => {
  const { ctx, data } = load(null);
  assert.equal(ctx.Forge.storage.writeJson('forge.files', { 'a.js': '1' }), true);
  assert.equal(data.get('forge.files'), '{"a.js":"1"}');
  await settle();
});

test('a store that never answers leaves the marker alone and the save intact', async () => {
  const store = memoryStore({ set: () => new Promise(() => {}) });
  const { ctx, data } = load(store);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  assert.equal(data.get('forge.cfg'), '{"theme":"dark"}');
  assert.equal(JSON.parse(data.get('forge.import.done')).checksums['forge.cfg'], 'stale', 'no marker refresh over a write that never landed');
});

test('a store that takes a different value leaves the marker alone', async () => {
  const store = memoryStore({ get: async () => 'something else' });
  const { ctx, data } = load(store);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  assert.equal(JSON.parse(data.get('forge.import.done')).checksums['forge.cfg'], 'stale');
});

test('a save with no marker does not create one: only an import opens the door', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  assert.equal(data.get('forge.import.done') ?? null, null);
  assert.equal(store.map.get('forge.cfg'), '{"theme":"dark"}', 'the copy still catches up');
});

test('a key outside the project is not mirrored', async () => {
  const store = memoryStore();
  const { ctx } = load(store);
  ctx.Forge.storage.writeText('forge.ui.lang', 'ar');
  await settle();
  assert.equal(store.map.size, 0);
});

test('a family key is mirrored, because the family is part of the project', async () => {
  const store = memoryStore();
  const { ctx } = load(store);
  ctx.Forge.storage.writeText('forge.brain.mem.one', 'a note');
  await settle();
  assert.equal(store.map.get('forge.brain.mem.one'), 'a note');
});

test('a refreshed marker is kept in the store too, so a wipe that takes the browser copy still leaves one to verify against', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  assert.equal(store.map.get('forge.import.done'), data.get('forge.import.done'), 'the store holds the same marker raw holds');
});

test('a write made before the store opened is caught up once it has, from what raw holds then', async () => {
  const { ctx, data } = load(null);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'early' });
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'later' });
  const store = memoryStore();
  ctx.ForgeKeyStore = store;
  assert.equal(ctx.Forge.storage.flushPendingMirror(), 1);
  await settle();
  assert.equal(store.map.get('forge.cfg'), '{"theme":"later"}', 'the copy holds what raw holds now');
  assert.notEqual(JSON.parse(data.get('forge.import.done')).checksums['forge.cfg'], 'stale');
});

test('early writes are dropped, not mirrored, when the project was just restored over them', async () => {
  const { ctx, data } = load(null);
  data.set('forge.import.done', markerFor(['forge.cfg']));
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'default' });
  const store = memoryStore();
  store.map.set('forge.cfg', '{"theme":"saved"}');
  ctx.ForgeKeyStore = store;
  ctx.Forge.storage.dropPendingMirror();
  assert.equal(ctx.Forge.storage.flushPendingMirror(), 0);
  await settle();
  assert.equal(store.map.get('forge.cfg'), '{"theme":"saved"}', 'the restored copy is not overwritten by the app\'s own defaults');
});

test('a write is not skipped as unchanged when something else has changed the key since: raw is what decides', () => {
  const { ctx, data } = load(null);
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  data.set('forge.cfg', '{"theme":"edited elsewhere"}');
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  assert.equal(data.get('forge.cfg'), '{"theme":"dark"}');
});

test('a failed files mirror followed by a good cfg mirror leaves the files time where it was', async () => {
  const store = memoryStore({ set: async (k, v) => { if (k === 'forge.files') throw new Error('slow'); store.map.set(k, v); } });
  const { ctx, data } = load(store);
  data.set('forge.import.done', JSON.stringify({ at: 100, times: { 'forge.files': 100, 'forge.cfg': 100 }, keys: ['forge.files', 'forge.cfg'], checksums: { 'forge.files': 'old', 'forge.cfg': 'old' } }));
  ctx.Forge.storage.writeJson('forge.files', { 'a.js': 'new work' });
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  const marker = JSON.parse(data.get('forge.import.done'));
  assert.equal(marker.times['forge.files'], 100, 'the files in the store are as old as they were');
  assert.ok(marker.times['forge.cfg'] > 100, 'the cfg time moved');
  assert.equal(marker.at, 100, 'the project time is the files time');
  assert.equal(marker.checksums['forge.files'], 'old');
});

test('a files mirror that lands moves the files time and the project time with it', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  data.set('forge.import.done', JSON.stringify({ at: 100, times: { 'forge.files': 100, 'forge.cfg': 100 }, keys: ['forge.files', 'forge.cfg'], checksums: { 'forge.files': 'old', 'forge.cfg': 'old' } }));
  ctx.Forge.storage.writeJson('forge.files', { 'a.js': 'new work' });
  await settle();
  const marker = JSON.parse(data.get('forge.import.done'));
  assert.ok(marker.times['forge.files'] > 100);
  assert.equal(marker.at, marker.times['forge.files']);
});

test('with the browser marker gone, a save refreshes the store marker and puts the browser one back: the store marker follows the store', async () => {
  const store = memoryStore();
  store.map.set('forge.import.done', JSON.stringify({ at: 100, keys: ['forge.files', 'forge.cfg'], checksums: { 'forge.files': 'old', 'forge.cfg': 'old' } }));
  const { ctx, data } = load(store);
  assert.equal(data.get('forge.import.done'), undefined);
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  const inStore = JSON.parse(store.map.get('forge.import.done'));
  assert.notEqual(inStore.checksums['forge.cfg'], 'old', 'the store marker tracks the store');
  assert.equal(inStore.checksums['forge.files'], 'old');
  assert.equal(inStore.times['forge.files'], 100);
  assert.ok(data.get('forge.import.done'), 'the browser marker is back');
});

test('with no marker anywhere a save still creates none', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  ctx.Forge.storage.writeJson('forge.cfg', { theme: 'dark' });
  await settle();
  assert.equal(data.get('forge.import.done'), undefined);
  assert.equal(store.map.has('forge.import.done'), false);
});
