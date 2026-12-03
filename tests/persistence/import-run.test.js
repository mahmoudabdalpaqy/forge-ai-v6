// tests/persistence/import-run.test.js
// The run, judged by what it leaves behind when it cannot finish. Every failure path must leave no marker, because the marker is the
// only thing that lets the app read from the store, and a marker over a half-written store is a project assembled from two copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, checksumOf } from '../../packages/persistence/import-v5.js';
import { runImport } from '../../packages/persistence/import-run.js';
import { readMarker, IMPORT_MARKER_KEY } from '../../packages/persistence/read-source.js';
import { memoryKeyStore, openKeyStore } from '../../packages/persistence/key-store.js';

const rawOf = (entries = {}) => ({
  map: new Map(Object.entries(entries)),
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; },
  setItem(k, v) { this.map.set(k, String(v)); },
  keys() { return [...this.map.keys()]; },
});

const source = () => rawOf({
  'forge.cfg': JSON.stringify({ theme: 'dark' }),
  'forge.files': JSON.stringify({ 'src/a.js': 'console.log(1)' }),
});

test('a run writes every carried key, reads them back, and leaves a marker last', async () => {
  const storage = source();
  const store = memoryKeyStore();
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store, plan, now: 2000 });
  assert.equal(result.ok, true);
  assert.equal(result.reason, 'imported');
  assert.equal(result.written, plan.carried.length);
  assert.equal(await store.get('forge.cfg'), JSON.stringify({ theme: 'dark' }));
  const marker = readMarker(storage);
  assert.ok(marker, 'the marker is there');
  assert.deepEqual(marker.keys.sort(), plan.carried.map((c) => c.key).sort());
  assert.equal(marker.checksums['forge.cfg'], checksumOf(JSON.stringify({ theme: 'dark' })));
  assert.equal(marker.at, 2000, 'the marker records when the run finished');
});

test('a store that is not there writes nothing and leaves no marker', async () => {
  const storage = source();
  const gone = await openKeyStore({ indexedDB: null });
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store: gone, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'store-unavailable');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('a store that takes one key and fails on the next leaves no marker', async () => {
  const storage = source();
  const store = memoryKeyStore();
  let calls = 0;
  const flaky = { available: true, get: (k) => store.get(k), setMany: (e) => store.setMany(e), remove: (k) => store.remove(k), set: async (k, v) => { calls += 1; if (calls === 2) throw new Error('quota'); return store.set(k, v); } };
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store: flaky, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'store-write-failed');
  assert.equal(result.written, 0, 'nothing was made live');
  assert.deepEqual(await store.keys(), [], 'the staged copy is gone and no real key was written');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null, 'no marker over a half-written store');
});

test('a store that gives back something else leaves no marker', async () => {
  const storage = source();
  const store = memoryKeyStore();
  const lying = { available: true, setMany: (e) => store.setMany(e), remove: (k) => store.remove(k), set: (k, v) => store.set(k, v), get: async () => '{"theme":"trunc' };
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store: lying, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'store-mismatch');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('a source that changed under the plan stops the run before it writes that key', async () => {
  const storage = source();
  const store = memoryKeyStore();
  const plan = planImport({ storage, now: 1000 });
  storage.setItem('forge.cfg', '{"theme":"light"}');
  const result = await runImport({ storage, store, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'source-changed');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('nothing is deleted from the raw side by a run', async () => {
  const storage = source();
  const before = new Map(storage.map);
  const store = memoryKeyStore();
  const plan = planImport({ storage, now: 1000 });
  await runImport({ storage, store, plan });
  for (const [k, v] of before) assert.equal(storage.getItem(k), v, `${k} is still there`);
});

test('a plan with a refused key writes nothing and leaves no marker', async () => {
  const storage = rawOf({ 'forge.cfg': '{"theme":"dark"}', 'forge.hist': 'not json at all' });
  const store = memoryKeyStore();
  const plan = planImport({ storage, now: 1000 });
  assert.ok(plan.refused.length > 0, 'the plan has a refused key');
  const result = await runImport({ storage, store, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'refused-keys');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
  assert.deepEqual(await store.keys(), [], 'nothing reached the store');
});

test('a store write that never settles stops the run instead of hanging it', async () => {
  const storage = source();
  const stuck = { available: true, setMany: async () => {}, remove: async () => {}, set: () => new Promise(() => {}), get: async () => null };
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store: stuck, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'store-write-failed');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('a store whose set succeeds and whose get never settles stops the run instead of hanging it', async () => {
  const storage = source();
  const half = { available: true, setMany: async () => {}, remove: async () => {}, set: async () => {}, get: () => new Promise(() => {}) };
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store: half, plan });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'store-read-failed');
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('the marker is also in the store, because a wipe takes the browser copy of it with the project', async () => {
  const storage = source();
  const store = memoryKeyStore();
  const plan = planImport({ storage, now: 1000 });
  const result = await runImport({ storage, store, plan, now: 2000 });
  assert.equal(result.markerInStore, true);
  assert.equal(await store.get(IMPORT_MARKER_KEY), storage.getItem(IMPORT_MARKER_KEY));
});

const OLD = { 'forge.cfg': JSON.stringify({ theme: 'old' }), 'forge.files': JSON.stringify({ 'src/a.js': 'old' }) };

test('a run that fails while staging leaves a previously saved copy exactly as it was', async () => {
  const storage = source();
  const store = memoryKeyStore({ ...OLD });
  const before = JSON.stringify(await Promise.all((await store.keys()).sort().map(async (k) => [k, await store.get(k)])));
  let calls = 0;
  const flaky = { available: true, get: (k) => store.get(k), setMany: (e) => store.setMany(e), remove: (k) => store.remove(k), set: async (k, v) => { calls += 1; if (calls === 2) throw new Error('quota'); return store.set(k, v); } };
  const result = await runImport({ storage, store: flaky, plan: planImport({ storage, now: 1000 }) });
  assert.equal(result.ok, false);
  assert.equal(result.written, 0);
  const after = JSON.stringify(await Promise.all((await store.keys()).sort().map(async (k) => [k, await store.get(k)])));
  assert.equal(after, before, 'the store is byte for byte what it was, staging included');
});

test('a commit that fails leaves the previously saved copy exactly as it was and removes the staging', async () => {
  const storage = source();
  const store = memoryKeyStore({ ...OLD });
  const failing = { available: true, get: (k) => store.get(k), set: (k, v) => store.set(k, v), remove: (k) => store.remove(k), setMany: async () => { throw new Error('aborted'); } };
  const result = await runImport({ storage, store: failing, plan: planImport({ storage, now: 1000 }) });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'commit-failed');
  assert.equal(result.written, 0);
  assert.deepEqual((await store.keys()).sort(), Object.keys(OLD).sort());
  assert.equal(await store.get('forge.cfg'), OLD['forge.cfg']);
  assert.equal(storage.getItem(IMPORT_MARKER_KEY), null);
});

test('nothing is live in the store until the commit: during staging the real keys still hold the old values', async () => {
  const storage = source();
  const store = memoryKeyStore({ ...OLD });
  const seen = [];
  const watching = { available: true, get: (k) => store.get(k), remove: (k) => store.remove(k), setMany: (e) => store.setMany(e), set: async (k, v) => { await store.set(k, v); seen.push(await store.get('forge.cfg')); } };
  await runImport({ storage, store: watching, plan: planImport({ storage, now: 1000 }) });
  assert.ok(seen.length > 0 && seen.every((v) => v === OLD['forge.cfg']), 'every staging write left the real key alone');
  assert.equal(await store.get('forge.cfg'), JSON.stringify({ theme: 'dark' }), 'and the commit then made it live');
});

test('a successful run leaves no staging behind and a store without a batch write is refused whole', async () => {
  const storage = source();
  const store = memoryKeyStore();
  const result = await runImport({ storage, store, plan: planImport({ storage, now: 1000 }), now: 5 });
  assert.equal(result.ok, true);
  assert.ok((await store.keys()).every((k) => !k.startsWith('forge.import.stage.')));
  const plain = { available: true, get: (k) => store.get(k), set: (k, v) => store.set(k, v) };
  const refused = await runImport({ storage: source(), store: plain, plan: planImport({ storage: source(), now: 1000 }) });
  assert.equal(refused.reason, 'store-no-batch');
  assert.equal(refused.written, 0);
});

test('the sweep on open removes every staging key and nothing else', async () => {
  const { sweepStage } = await import('../../packages/persistence/import-run.js');
  const store = memoryKeyStore({ 'forge.cfg': '{}', 'forge.import.stage.forge.cfg': 'x', 'forge.import.stage.forge.files': 'y' });
  assert.deepEqual(await sweepStage(store), { swept: 2, reason: null });
  assert.deepEqual(await store.keys(), ['forge.cfg']);
});

test('the sweep says when its listing failed, instead of reporting nothing to sweep', async () => {
  const { sweepStage } = await import('../../packages/persistence/import-run.js');
  const store = memoryKeyStore({ 'forge.import.stage.a': 'x' });
  store.failKeys(1);
  assert.deepEqual(await sweepStage(store), { swept: 0, reason: 'listing-failed' });
  assert.deepEqual(await store.keys(), ['forge.import.stage.a'], 'nothing was swept');
  assert.deepEqual(await sweepStage(store), { swept: 1, reason: null }, 'the next sweep, with a working listing, cleans up');
});
