// tests/persistence/materialise.test.js
// Bringing the project back, judged by when it refuses and by what it says it did. A store that does not verify must leave the page
// untouched; a store that does must come back through staging and commit, with the time of the copy so the person can be told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { materialise } from '../../packages/persistence/materialise.js';
import { readMarker, writeMarker } from '../../packages/persistence/read-source.js';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { checksumOf } from '../../packages/persistence/import-v5.js';
import { STAGING_PREFIX, COMMIT_KEY } from '../../packages/persistence/import-apply.js';

const rawOf = (entries = {}) => ({
  map: new Map(Object.entries(entries)),
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; },
  setItem(k, v) { this.map.set(k, String(v)); },
  removeItem(k) { this.map.delete(k); },
  keys() { return [...this.map.keys()]; },
});

const project = { 'forge.cfg': '{"theme":"dark"}', 'forge.files': '{"src/a.js":"1"}' };

async function pair(entries = project, at = 1234) {
  const raw = rawOf(entries);
  const store = memoryKeyStore(entries);
  const checksums = {};
  for (const [k, v] of Object.entries(entries)) checksums[k] = checksumOf(v);
  writeMarker(raw, { keys: Object.keys(entries), checksums, at });
  return { raw, store };
}

test('a verified store is written back into the copy every reader uses, and says when the copy was taken', async () => {
  const { raw, store } = await pair();
  for (const k of Object.keys(project)) raw.removeItem(k);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, true);
  assert.equal(result.reason, 'restored');
  assert.deepEqual(result.keys.sort(), Object.keys(project).sort());
  assert.equal(result.at, 1234, 'the time of the copy, so the person can be told how old it is');
  assert.equal(raw.getItem('forge.cfg'), project['forge.cfg']);
});

test('a store that does not verify writes nothing at all', async () => {
  const { raw, store } = await pair();
  raw.setItem('forge.cfg', '{"theme":"light"}');
  const before = new Map(raw.map);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'marker-stale');
  for (const [k, v] of before) assert.equal(raw.getItem(k), v);
});

test('no marker means no materialise', async () => {
  const raw = rawOf(project);
  const store = memoryKeyStore(project);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'no-marker');
});

test('a store that is not there means no materialise', async () => {
  const { raw } = await pair();
  const result = await materialise({ storage: raw, store: { available: false }, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'store-unavailable');
});

test('the write goes through staging and leaves nothing behind', async () => {
  const { raw, store } = await pair();
  await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal([...raw.map.keys()].filter((k) => k.startsWith(STAGING_PREFIX)).length, 0, 'no staging left behind');
  assert.equal(raw.getItem(COMMIT_KEY), null, 'no commit record left behind');
});

test('a wipe takes the marker with the project: the marker the store holds restores both, and the marker goes back beside them', async () => {
  const { raw, store } = await pair();
  await store.set('forge.import.done', raw.getItem('forge.import.done'));
  const { parseMarker } = await import('../../packages/persistence/read-source.js');
  const wiped = rawOf({});
  const marker = parseMarker(await store.get('forge.import.done'));
  assert.ok(marker, 'the store holds a marker the same rule accepts');
  const result = await materialise({ storage: wiped, store, marker });
  assert.equal(result.materialised, true);
  assert.equal(wiped.getItem('forge.files'), project['forge.files']);
  assert.ok(readMarker(wiped), 'the marker is back beside the project, so the next open verifies as usual');
  assert.equal(result.at, 1234);
});

test('a wipe with a corrupted store restores nothing and writes nothing', async () => {
  const { raw, store } = await pair();
  const { parseMarker } = await import('../../packages/persistence/read-source.js');
  const marker = parseMarker(raw.getItem('forge.import.done'));
  await store.set('forge.files', '{"src/a.js":"tampered"}');
  const wiped = rawOf({});
  const result = await materialise({ storage: wiped, store, marker });
  assert.equal(result.materialised, false);
  assert.equal(wiped.map.size, 0);
});

test('a partly missing project is not restored and does not claim to be: raw-partial, nothing written', async () => {
  const { raw, store } = await pair();
  raw.removeItem('forge.files');
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'raw-partial');
  assert.equal(raw.getItem('forge.files'), null);
});

test('a project that is there and matches is the normal open: nothing is written and nothing is announced', async () => {
  const { raw, store } = await pair();
  const before = new Map(raw.map);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'in-sync');
  assert.deepEqual([...raw.map], [...before]);
});

// The crash between the store's commit and the browser's own marker write: the store holds new data and the marker committed with
// it, the browser's marker still describes the old project.
async function crashedAfterCommit() {
  const { raw, store } = await pair();
  const next = { 'forge.cfg': '{"theme":"light"}', 'forge.files': '{"src/a.js":"2"}' };
  const checksums = {};
  for (const [k, v] of Object.entries(next)) checksums[k] = checksumOf(v);
  const marker = JSON.stringify({ at: 9999, keys: Object.keys(next).sort(), checksums });
  await store.setMany({ ...next, 'forge.import.done': marker });
  return { raw, store, next };
}

test('project gone and the browser marker stale: the store\'s own marker decides, and the newer copy comes back', async () => {
  const { raw, store, next } = await crashedAfterCommit();
  for (const k of Object.keys(project)) raw.removeItem(k);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, true);
  assert.equal(result.at, 9999, 'the time of the copy that was used, not the stale marker\'s');
  assert.equal(raw.getItem('forge.files'), next['forge.files']);
  assert.equal(readMarker(raw).at, 9999, 'the browser marker is brought up to date beside the project');
});

test('project present and the browser marker stale: nothing is restored and nothing is written', async () => {
  const { raw, store } = await crashedAfterCommit();
  const before = new Map(raw.map);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(result.materialised, false);
  for (const [k, v] of before) assert.equal(raw.getItem(k), v);
  assert.equal(raw.map.size, before.size);
});

// Item 4: the app's own copy against the saved copy, one test per branch.
async function gone(at = 1234) {
  const { raw, store } = await pair(project, at);
  for (const k of Object.keys(project)) raw.removeItem(k);
  return { raw, store };
}
const appAt = (at, hasFiles = true) => async () => ({ hasFiles, at });

test('app copy newer than the saved copy: the app\'s copy wins, nothing is written, and its time is reported', async () => {
  const { raw, store } = await gone(1234);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(5000) });
  assert.equal(result.materialised, true);
  assert.equal(result.reason, 'restored-rest');
  assert.equal(result.source, 'app');
  assert.equal(result.at, 5000);
  assert.equal(raw.getItem('forge.files'), null, 'the files are the app\'s to bring back, not written from the saved copy');
  assert.equal(raw.getItem('forge.cfg'), project['forge.cfg'], 'the rest of the project comes from the verified saved copy');
  assert.deepEqual(result.keys, ['forge.cfg']);
});

test('saved copy newer than the app copy: the saved copy comes back', async () => {
  const { raw, store } = await gone(9000);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(5000) });
  assert.equal(result.materialised, true);
  assert.equal(result.at, 9000);
});

test('equal times: the app copy wins', async () => {
  const { raw, store } = await gone(5000);
  const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(5000) });
  assert.equal(result.source, 'app');
});

test('an app copy with no readable time loses to a dated saved copy that verifies, and the person is told that copy\'s time', async () => {
  for (const bad of [undefined, null, 'soon', NaN]) {
    const { raw, store } = await gone(9000);
    const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(bad) });
    assert.equal(result.materialised, true, `at=${String(bad)}`);
    assert.equal(result.at, 9000, 'a dated copy is the one that can be told');
    assert.notEqual(result.source, 'app');
  }
});

test('an app copy with no readable time still restores when the saved copy does not verify, and Settings has nothing to blame on a verified copy', async () => {
  const { raw, store } = await gone(9000);
  await store.set('forge.cfg', '{"theme":"CORRUPT');
  const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(undefined) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'store-mismatch', 'the saved copy failed to verify, and that is what is said');
});

test('a tie goes to the app copy, and a saved copy with no time never beats a dated app copy', async () => {
  { const { raw, store } = await gone(9000); const r = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(9000) }); assert.equal(r.source, 'app'); }
  { const raw = rawOf(); const store = memoryKeyStore(project); raw.setItem('forge.import.done', JSON.stringify({ keys: Object.keys(project), checksums: Object.fromEntries(Object.entries(project).map(([k, v]) => [k, checksumOf(v)])) }));
    for (const k of Object.keys(project)) raw.removeItem(k);
    const r = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(5000) }); assert.equal(r.source, 'app'); }
});

test('the comparison uses forge.files\' own time, not the time of whichever key was saved last', async () => {
  const sums = Object.fromEntries(Object.entries(project).map(([k, v]) => [k, checksumOf(v)]));
  const make = () => { const raw = rawOf(); const store = memoryKeyStore(project); writeMarker(raw, { keys: Object.keys(project), checksums: sums, at: 1000, times: { 'forge.files': 1000, 'forge.cfg': 9000 } }); for (const k of Object.keys(project)) raw.removeItem(k); return { raw, store }; };
  const a = make();
  assert.equal(readMarker(a.raw).at, 1000, 'the project time is the files time');
  const r = await materialise({ storage: a.raw, store: a.store, marker: readMarker(a.raw), appCopy: appAt(5000) });
  assert.equal(r.source, 'app', 'the files in the store are older than the app copy, whatever the other key says');
  assert.equal(r.at, 5000);
  const b = make();
  const r2 = await materialise({ storage: b.raw, store: b.store, marker: readMarker(b.raw), appCopy: appAt(500) });
  assert.equal(r2.materialised, true);
  assert.equal(r2.at, 1000);
});

test('no app copy, an empty one, or one that cannot be read: the saved copy comes back', async () => {
  for (const appCopy of [async () => null, appAt(5000, false), async () => { throw new Error('idb'); }]) {
    const { raw, store } = await gone(1234);
    const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy });
    assert.equal(result.materialised, true);
  }
});

test('the app copy is not even read while the project is there', async () => {
  const { raw, store } = await pair();
  let read = 0;
  await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: async () => { read += 1; return { hasFiles: true, at: 1 }; } });
  assert.equal(read, 0);
});

test('the app copy wins but the saved copy does not verify: nothing is written and the app restores as it always has', async () => {
  const { raw, store } = await gone(1234);
  await store.set('forge.cfg', '{"theme":"CORRUPT');
  const result = await materialise({ storage: raw, store, marker: readMarker(raw), appCopy: appAt(5000) });
  assert.equal(result.materialised, false);
  assert.equal(result.reason, 'app-copy');
  assert.equal(raw.map.has('forge.cfg'), false);
});
