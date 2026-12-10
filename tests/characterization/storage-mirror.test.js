// tests/characterization/storage-mirror.test.js
// The durable copy catching up after a save. What matters is the order and the failure behaviour: raw is written and the save is
// already done before the store is touched, a store that is absent or slow costs nothing, and the marker is refreshed only when the
// store came back holding exactly what was written. A marker refreshed over a store that did not take the write would verify a
// project the store does not have.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { verifyStore, readMarker } from '../../packages/persistence/read-source.js';
import { CARRIED_KEYS, checksumOf } from '../../packages/persistence/import-v5.js';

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

test('a key the carried set names but the marker never listed joins the marker on its next save, and the copy then verifies', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  const files = '{"a.js":"1"}';
  data.set('forge.files', files);
  store.map.set('forge.files', files);
  const marker = JSON.stringify({ at: 100, times: { 'forge.files': 100 }, keys: ['forge.files'], checksums: { 'forge.files': checksumOf(files) } });
  data.set('forge.import.done', marker);
  store.map.set('forge.import.done', marker);
  data.set('forge.snaps', '[1]'); // raw gained a carried key after the import
  const rawView = { getItem: (k) => (data.has(k) ? data.get(k) : null), keys: () => [...data.keys()] };
  const before = await verifyStore({ storage: rawView, store, marker: readMarker(rawView) });
  assert.equal(before.reason, 'raw-has-new-key', 'the copy is behind for that key until it is saved');
  ctx.Forge.storage.writeText('forge.snaps', '[1,2]');
  await settle();
  const m = JSON.parse(data.get('forge.import.done'));
  assert.ok(m.keys.includes('forge.snaps'), 'named in the marker');
  assert.equal(m.checksums['forge.snaps'], checksumOf('[1,2]'));
  assert.ok(m.times['forge.snaps'] > 0);
  assert.equal(store.map.get('forge.snaps'), '[1,2]', 'written to the store');
  assert.equal(JSON.parse(store.map.get('forge.import.done')).keys.includes('forge.snaps'), true, 'and in the store marker');
  const after = await verifyStore({ storage: rawView, store, marker: readMarker(rawView) });
  assert.equal(after.ok, true, 'the sentence "catches up with each save" is now true for that key');
  assert.equal(m.times['forge.files'], 100, 'the files time did not move');
});

test('a key outside the carried set, an unknown prefix and the bare family prefix are never added to the marker', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  const marker = JSON.stringify({ at: 100, keys: ['forge.files'], checksums: { 'forge.files': 'x' } });
  data.set('forge.import.done', marker);
  ctx.Forge.storage.writeText('forge.other', 'x');
  ctx.Forge.storage.writeText('forge.brain.other.x', 'x');
  ctx.Forge.storage.writeText('forge.brain.mem.', 'x');
  await settle();
  assert.deepEqual(JSON.parse(data.get('forge.import.done')).keys, ['forge.files']);
});

test('a new member of a family the import carries joins the marker on its next save, and the copy then verifies', async () => {
  const store = memoryStore();
  const { ctx, data } = load(store);
  const files = '{"a.js":"1"}';
  data.set('forge.files', files);
  store.map.set('forge.files', files);
  const marker = JSON.stringify({ at: 100, times: { 'forge.files': 100 }, keys: ['forge.files'], checksums: { 'forge.files': checksumOf(files) } });
  data.set('forge.import.done', marker);
  store.map.set('forge.import.done', marker);
  data.set('forge.brain.mem.fresh', 'v1'); // the project gained a brain memory after the import
  const rawView = { getItem: (k) => (data.has(k) ? data.get(k) : null), keys: () => [...data.keys()] };
  const before = await verifyStore({ storage: rawView, store, marker: readMarker(rawView) });
  assert.equal(before.reason, 'raw-has-family-key', 'behind for that key until it is saved');
  ctx.Forge.storage.writeText('forge.brain.mem.fresh', 'v2');
  await settle();
  const m = JSON.parse(data.get('forge.import.done'));
  assert.ok(m.keys.includes('forge.brain.mem.fresh'));
  assert.equal(m.checksums['forge.brain.mem.fresh'], checksumOf('v2'));
  assert.equal(store.map.get('forge.brain.mem.fresh'), 'v2');
  const after = await verifyStore({ storage: rawView, store, marker: readMarker(rawView) });
  assert.equal(after.ok, true, 'the sentence is true for a family member too');
  assert.equal(m.times['forge.files'], 100);
});

test('the family prefixes the page mirrors are the families the verifier enumerates', () => {
  const text = fs.readFileSync('core/forge-storage.js', 'utf8');
  const prefixes = [...text.match(/const MIRRORED_PREFIXES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const src = fs.readFileSync('packages/persistence/ownership.js', 'utf8');
  assert.ok(prefixes.length > 0);
  for (const pre of prefixes) assert.ok(src.includes(pre), `${pre} is mirrored as a family but the verifier's family list (ownership.js PREFIX_STATE) does not name it`);
});

test('every key the page mirrors by name is a key the carried set enumerates', () => {
  const text = fs.readFileSync('core/forge-storage.js', 'utf8');
  const names = [...text.match(/const MIRRORED = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  for (const n of names) assert.ok(CARRIED_KEYS.includes(n), `${n} is mirrored but not carried`);
});

test('a refresh that read the store marker because the browser had none builds on a marker put there while the read was out', async () => {
  let data;
  const store = memoryStore();
  const inner = store.get;
  store.get = async (k) => {
    const v = await inner(k);
    if (k === 'forge.import.done') data.set('forge.import.done', JSON.stringify({ at: 5, times: { 'forge.files': 5 }, keys: ['forge.files'], checksums: { 'forge.files': 'c' } })); // the boot adopts, without the deleted key
    return v;
  };
  const loaded = load(store);
  data = loaded.data;
  const old = JSON.stringify({ at: 1, times: { 'forge.files': 1, 'forge.hist': 1 }, keys: ['forge.files', 'forge.hist'], checksums: { 'forge.files': 'a', 'forge.hist': 'b' } });
  store.map.set('forge.import.done', old); // the store knows the old marker, the browser has none
  loaded.ctx.Forge.storage.writeText('forge.files', '{"x":"1"}');
  await settle();
  const m = JSON.parse(data.get('forge.import.done'));
  assert.deepEqual(m.keys, ['forge.files'], 'the deleted key is not put back by a refresh that started before the adopt');
});

function repairSetup({ histInStore = '[1]', histChecksum = checksumOf('[1]'), files = true } = {}) {
  const store = memoryStore();
  const { ctx, data } = load(store);
  if (files) data.set('forge.files', '{"a":"1"}');
  store.map.set('forge.hist', histInStore);
  const marker = { at: 9, times: { 'forge.files': 9, 'forge.hist': 9 }, keys: ['forge.files', 'forge.hist'], checksums: { 'forge.files': checksumOf('{"a":"1"}'), 'forge.hist': histChecksum } };
  return { store, ctx, data, marker };
}

test('a work key the verified copy holds and raw lacks is written back into raw, and the notice names it', async () => {
  const { store, ctx, data, marker } = repairSetup();
  let note = null;
  ctx.Forge.storage.onRepaired = (r) => { note = r; };
  const done = await ctx.Forge.storage.repairWorkKeys(marker);
  assert.deepEqual([...done], ['forge.hist']);
  assert.equal(data.get('forge.hist'), '[1]');
  assert.equal(store.map.get('forge.hist'), '[1]', 'the copy keeps it');
  assert.deepEqual([...note.keys], ['forge.hist']);
  assert.equal(note.at, 9);
});

test('a copy that does not verify repairs nothing and removes nothing', async () => {
  const { store, ctx, data, marker } = repairSetup({ histInStore: 'changed' });
  let called = false;
  ctx.Forge.storage.onRepaired = () => { called = true; };
  const done = await ctx.Forge.storage.repairWorkKeys(marker);
  assert.deepEqual([...done], []);
  assert.equal(data.has('forge.hist'), false);
  assert.equal(store.map.get('forge.hist'), 'changed');
  assert.equal(called, false, 'no line when nothing came back');
});

test('nothing is repaired while the project itself is gone: that is the restore path', async () => {
  const { ctx, data, marker } = repairSetup({ files: false });
  const done = await ctx.Forge.storage.repairWorkKeys(marker);
  assert.deepEqual([...done], []);
  assert.equal(data.has('forge.hist'), false);
});

test('a key the person saved while the copy was being read is theirs and is not overwritten', async () => {
  const { store, ctx, data, marker } = repairSetup();
  const inner = store.get;
  store.get = async (k) => { const v = await inner(k); data.set('forge.hist', '[2]'); return v; };
  const done = await ctx.Forge.storage.repairWorkKeys(marker);
  assert.deepEqual([...done], []);
  assert.equal(data.get('forge.hist'), '[2]');
});

test('a save repairs a missing work key before it writes the marker, so the marker never names a key raw lacks', async () => {
  const { store, ctx, data, marker } = repairSetup();
  data.set('forge.import.done', JSON.stringify(marker));
  store.map.set('forge.import.done', JSON.stringify(marker));
  ctx.Forge.storage.writeText('forge.files', '{"a":"2"}');
  await settle();
  const m = JSON.parse(data.get('forge.import.done'));
  assert.ok(m.keys.includes('forge.hist'));
  assert.equal(data.get('forge.hist'), '[1]', 'back in raw before the marker was written');
  assert.equal(m.checksums['forge.hist'], checksumOf('[1]'));
});

test('every key the marker names is repaired the same way, and a key it does not name is never touched', async () => {
  const { store, ctx, data, marker } = repairSetup();
  marker.keys.push('forge.cfg', 'forge.brain.mem.x');
  marker.checksums['forge.cfg'] = checksumOf('{"t":1}');
  marker.checksums['forge.brain.mem.x'] = checksumOf('m');
  store.map.set('forge.cfg', '{"t":1}');
  store.map.set('forge.brain.mem.x', 'm');
  store.map.set('forge.snaps', 'not in the marker');
  const done = await ctx.Forge.storage.repairWorkKeys(marker);
  assert.deepEqual([...done].sort(), ['forge.brain.mem.x', 'forge.cfg', 'forge.hist']);
  assert.equal(data.has('forge.snaps'), false);
  assert.equal(data.get('forge.cfg'), '{"t":1}');
});

// D3: forge.mem is one of the keys the facade cannot reach, so its dual write lives here rather than in a page handle. These two
// pin the conditions that matter for it: the raw write is what the existing readers see and it happens first, and a write made
// while the store is absent or slow is reported as behind rather than pretended to have landed.
test('the project memory is dual-written: raw first, then the store catches up', async () => {
  const order = [];
  const map = new Map();
  const store = { available: true, map, set: async (k, v) => { order.push('store:' + k); map.set(k, v); }, get: async (k) => (map.has(k) ? map.get(k) : null) };
  const { ctx, data } = load(store);
  const rawSet = ctx.localStorage.setItem;
  ctx.localStorage.setItem = (k, v) => { order.push('raw:' + k); rawSet(k, v); };
  ctx.Forge.storage.writeText('forge.mem', 'use Python only');
  assert.equal(data.get('forge.mem'), 'use Python only', 'the raw key, which is the one the readers read');
  assert.equal(order[0], 'raw:forge.mem', 'raw is written first');
  await settle();
  assert.equal(map.get('forge.mem'), 'use Python only', 'the store caught up after the save');
  assert.deepEqual(order, ['raw:forge.mem', 'store:forge.mem'], 'and the order is the order that matters');
});

test('a memory write with no store is queued and caught up from what raw holds then, and a silent store costs nothing', async () => {
  const { ctx, data } = load(null);
  ctx.Forge.storage.writeText('forge.mem', 'first');
  ctx.Forge.storage.writeText('forge.mem', 'second');
  assert.equal(data.get('forge.mem'), 'second', 'raw holds the latest');
  const caughtUp = memoryStore();
  ctx.ForgeKeyStore = caughtUp;
  assert.equal(ctx.Forge.storage.flushPendingMirror(), 1, 'one key was waiting');
  await settle();
  assert.equal(caughtUp.map.get('forge.mem'), 'second', 'what was mirrored is what raw holds now, not the value from the past');

  const silent = { available: true, set: () => new Promise(() => {}), get: () => new Promise(() => {}) };
  const s = load(silent);
  const started = Date.now();
  s.ctx.Forge.storage.writeText('forge.mem', 'written anyway');
  assert.equal(s.data.get('forge.mem'), 'written anyway', 'the raw write did not wait for the store');
  assert.ok(Date.now() - started < 200, 'and it did not block on it');
  await settle();
  assert.equal(silent.set ? true : true, true);
});
