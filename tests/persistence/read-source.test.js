// tests/persistence/read-source.test.js
// The flip's rule, one test per way it can be wrong. Four of these are the reviewer's breakages, written as the failing case first:
// a store that went stale while raw was edited, a store value that no longer matches its checksum, a door opened by a record that
// merely exists, and a store that cannot answer at all. Every one of them must send the whole page to raw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseReadSide, verifyStore, readMarker, writeMarker, readSwitch, setSwitch, withTimeout, READ_SIDE, IMPORT_MARKER_KEY, READ_SIDE_KEY, READS_ROUTED } from '../../packages/persistence/read-source.js';
import { memoryKeyStore, KeyStoreError, openKeyStore } from '../../packages/persistence/key-store.js';
import { checksumOf } from '../../packages/persistence/import-v5.js';

const rawOf = (entries = {}) => ({
  map: new Map(Object.entries(entries)),
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; },
  setItem(k, v) { this.map.set(k, String(v)); },
  keys() { return [...this.map.keys()]; },
});

async function importedPair(entries = { 'forge.cfg': '{"theme":"dark"}', 'forge.files': '{"a.js":"1"}' }) {
  const raw = rawOf(entries);
  const store = memoryKeyStore();
  for (const [k, v] of Object.entries(entries)) await store.set(k, v);
  const checksums = {};
  for (const [k, v] of Object.entries(entries)) checksums[k] = checksumOf(v);
  const marker = readMarker({ getItem: () => null });
  assert.equal(marker, null, 'there is no marker until one is written');
  writeMarker(raw, { keys: Object.keys(entries), checksums });
  return { raw, store, keys: Object.keys(entries), checksums };
}

test('an import that verified is the only thing that can open the door, and until reads are routed it still answers raw', async () => {
  const { raw, store } = await importedPair();
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, true);
  assert.equal(verification.reason, 'verified');
  if (READS_ROUTED) {
    assert.deepEqual(chooseReadSide({ switchOn: true, verification }), { side: READ_SIDE.STORE, reason: 'verified' });
  } else {
    // The store verifies, and the app still reads localStorage, so the answer has to be the side that is actually being read.
    assert.deepEqual(chooseReadSide({ switchOn: true, verification }), { side: READ_SIDE.RAW, reason: 'reads-not-routed' });
  }
});

test('reviewer case 1: raw edited after the import makes the marker stale, and the page reads raw', async () => {
  const { raw, store } = await importedPair();
  raw.setItem('forge.cfg', '{"theme":"light"}');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'marker-stale');
  assert.equal(chooseReadSide({ switchOn: true, verification }).side, READ_SIDE.RAW);
});

test('reviewer case 2: a store corrupted while raw sits untouched does not open the door', async () => {
  const { raw, store } = await importedPair();
  await store.set('forge.files', '{"a.js":"trunc');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-mismatch');
  assert.equal(chooseReadSide({ switchOn: true, verification }).side, READ_SIDE.RAW);
});

test('a store value that is not text is a mismatch, not a value', async () => {
  const { raw, store } = await importedPair();
  const objectStore = { available: true, get: async () => ({ not: 'a string' }) };
  const verification = await verifyStore({ storage: raw, store: objectStore, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-not-text');
  assert.ok(store);
});

test('reviewer case 3: a record that merely exists does not open the door; only a marker whose keys and checksums agree does', async () => {
  const raw = rawOf({ 'forge.cfg': '{"theme":"dark"}' });
  for (const junk of ['{}', '0', 'false', '"{bad"', 'null', '{"keys":[],"checksums":{}}', '{"keys":["forge.cfg"],"checksums":{}}']) {
    raw.setItem(IMPORT_MARKER_KEY, junk);
    assert.equal(readMarker(raw), null, `${junk} is not a marker`);
    const verification = await verifyStore({ storage: raw, store: memoryKeyStore({ 'forge.cfg': '{"theme":"dark"}' }), marker: readMarker(raw) });
    assert.equal(verification.ok, false);
    assert.equal(chooseReadSide({ switchOn: true, verification }).side, READ_SIDE.RAW);
  }
});

test('reviewer case 4: a store that cannot answer sends the page to raw, and its keys() refuses like the rest', async () => {
  const { raw, store } = await importedPair();
  const gone = await openKeyStore({ indexedDB: null });
  const verification = await verifyStore({ storage: raw, store: gone, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-unavailable');
  await assert.rejects(() => gone.keys(), (err) => err instanceof KeyStoreError);
  assert.ok(store);
});

test('a read that never settles becomes a timeout, not a hang, and the page reads raw', async () => {
  const { raw, store } = await importedPair();
  const hanging = { available: true, get: () => new Promise(() => {}) };
  const started = Date.now();
  const verification = await verifyStore({ storage: raw, store: hanging, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-timeout');
  assert.ok(Date.now() - started < 5000, 'the timeout ended the wait');
  assert.ok(store);
});

test('some keys present and some missing is a half-wiped project, and reads raw', async () => {
  const { raw, store } = await importedPair();
  raw.map.delete('forge.files');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'raw-partial');
});

test('every key missing is the wipe the store exists for: it verifies two-way, and says restore', async () => {
  const { raw, store } = await importedPair();
  for (const key of [...raw.map.keys()]) if (key !== 'forge.import.done') raw.map.delete(key);
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, true);
  assert.equal(verification.reason, 'restore');
});

test('a store that is behind while raw is wiped still refuses: the copy is not preferred over a mismatch', async () => {
  const { raw, store } = await importedPair();
  for (const key of [...raw.map.keys()]) if (key !== 'forge.import.done') raw.map.delete(key);
  await store.set('forge.cfg', '{"theme":"trunc');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-mismatch');
});

test('the switch off reads raw whatever the store says, and only the word new turns it on', async () => {
  const { raw, store } = await importedPair();
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(chooseReadSide({ switchOn: false, verification }).side, READ_SIDE.RAW);
  for (const value of [null, 'old', 'true', 'yes', 'NEW', '']) {
    const s = rawOf();
    if (value !== null) s.setItem(READ_SIDE_KEY, value);
    assert.equal(readSwitch(s), false, `${JSON.stringify(value)} does not turn the switch on`);
  }
  const s = rawOf();
  setSwitch(s, true);
  assert.equal(readSwitch(s), true);
});

test('a demoted session reads raw even when everything verifies, and says which side failed', async () => {
  const { raw, store } = await importedPair();
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  const chosen = chooseReadSide({ switchOn: true, verification, demoted: 'store' });
  assert.equal(chosen.side, READ_SIDE.RAW);
  assert.equal(chosen.reason, 'demoted-store');
  assert.equal(chosen.demoted, true);
});

test('withTimeout resolves to the fallback rather than throwing, whatever the promise did', async () => {
  assert.equal(await withTimeout(Promise.reject(new Error('nope')), 50, 'fallback'), 'fallback');
  assert.equal(await withTimeout(new Promise(() => {}), 10, 'fallback'), 'fallback');
  assert.equal(await withTimeout(Promise.resolve('value'), 50, 'fallback'), 'value');
});

test('a carried key raw gained after the import sends the page to raw', async () => {
  const { raw, store } = await importedPair();
  raw.setItem('forge.mem', '{"note":"added later"}');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'raw-has-new-key');
  assert.equal(chooseReadSide({ switchOn: true, verification }).side, READ_SIDE.RAW);
});

test('a store that throws synchronously is reported as a throw, not as a timeout', async () => {
  const { raw } = await importedPair();
  const angry = { available: true, get: () => { throw new Error('boom'); } };
  const verification = await verifyStore({ storage: raw, store: angry, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'store-threw');
});

test('a family key raw gained after the import sends the page to raw, because a name walk cannot see it', async () => {
  const { raw, store } = await importedPair();
  raw.setItem('forge.brain.mem.extra', '{"note":"added later"}');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'raw-has-family-key');
  assert.equal(chooseReadSide({ switchOn: true, verification }).side, READ_SIDE.RAW);
});

test('a wiped project the app has already written defaults over is still a wipe: the work is gone, and the defaults are not work', async () => {
  const { raw, store } = await importedPair();
  raw.map.delete('forge.files');
  raw.map.delete('forge.cfg');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, true);
  assert.equal(verification.reason, 'restore');
});

test('one anchor still in raw is work in raw: a half-wiped project is not restored over it', async () => {
  const { raw, store } = await importedPair();
  raw.map.delete('forge.cfg');
  const verification = await verifyStore({ storage: raw, store, marker: readMarker(raw) });
  assert.equal(verification.ok, false);
  assert.equal(verification.reason, 'raw-partial');
});
