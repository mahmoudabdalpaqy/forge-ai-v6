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
