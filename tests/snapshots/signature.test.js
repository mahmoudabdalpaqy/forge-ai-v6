import test from 'node:test';
import assert from 'node:assert/strict';
import { runScenario } from './signature-scenario.js';
import { sha256 } from '../../packages/planning-ui/sha256.js';
import { takeSignature, sameSignature } from '../../packages/snapshots/signature.js';

function memoryDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() };
  const c = (v) => JSON.parse(JSON.stringify(v));
  return { data, async get(s, k) { return data[s].has(k) ? c(data[s].get(k)) : null; }, async put(s, v) { data[s].set(v.id, c(v)); }, async del(s, k) { data[s].delete(k); }, async all(s) { return [...data[s].values()].map(c); } };
}

test('signature: every write path of the store moves it (memory adapter; the real adapter is tests/browser/signature)', async () => {
  const rows = await runScenario(memoryDb(), sha256);
  for (const r of rows) assert.equal(r.moved, true, `${r.name} did not move the signature`);
  assert.equal(rows.length, 6);
});

test('signature: the eviction row is the one a count and usage.order would miss: counts equal, snapshot rows differ', async () => {
  const rows = await runScenario(memoryDb(), sha256);
  const ev = rows[rows.length - 1];
  assert.deepEqual(ev.before.counts, ev.after.counts);
});

test('signature: recordStep rewrites a row in place with the same id and order, so counts and order are blind to it', async () => {
  const rows = await runScenario(memoryDb(), sha256);
  const r = rows.find((x) => x.name === 'recordStep again with a different declaration');
  assert.deepEqual(r.before.counts, r.after.counts);
  assert.equal(r.before.order, r.after.order);
  assert.equal(r.moved, true);
});

test('signature: reading it changes nothing, and two reads of one state are equal', async () => {
  const db = memoryDb();
  assert.equal(sameSignature(await takeSignature(db, sha256), await takeSignature(db, sha256)), true);
});

test('signature: a record from before this build has no signature fields and is never read as "nothing changed"', () => {
  assert.equal(sameSignature(undefined, { counts: {} }), false);
  assert.equal(sameSignature({ counts: { snapshots: 1 } }, { counts: { snapshots: 1 } }), false, 'a partial record is not a match');
});

test('signature: each part moves on its own (kills the mutants where the snapshots checksum covered for a dropped field)', async () => {
  const one = async (name, write) => {
    const db = memoryDb();
    await db.put('meta', { id: 'usage', bytes: 1, order: 1 });
    const a = await takeSignature(db, sha256);
    await write(db);
    assert.equal(sameSignature(a, await takeSignature(db, sha256)), false, `${name} alone did not move the signature`);
  };
  await one('a blob key', (db) => db.put('blobs', { id: 'k', text: 't', bytes: 1 }));
  await one('a journal key', (db) => db.put('journal', { id: 'j', stepId: 's', at: 1 }));
  await one('usage.order', (db) => db.put('meta', { id: 'usage', bytes: 1, order: 2 }));
  await one('usage.bytes', (db) => db.put('meta', { id: 'usage', bytes: 2, order: 1 }));
  await one('a snapshot row, same id', async (db) => { await db.put('snapshots', { id: 's', order: 1, written: [] }); });
});

test('signature: a swap (one key out, another in) keeps every count and still moves it, for blobs and for the journal', async () => {
  const swap = async (store, a, b) => {
    const db = memoryDb();
    await db.put(store, a);
    const before = await takeSignature(db, sha256);
    await db.del(store, a.id); await db.put(store, b);
    const after = await takeSignature(db, sha256);
    assert.deepEqual(before.counts, after.counts);
    assert.equal(sameSignature(before, after), false, `${store} swap not seen`);
  };
  await swap('blobs', { id: 'k1', bytes: 1 }, { id: 'k2', bytes: 1 });
  await swap('journal', { id: 'j1' }, { id: 'j2' });
});
