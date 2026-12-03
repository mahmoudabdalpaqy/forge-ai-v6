// A crash after a capture's snapshot row and before its usage write leaves a row with order N+1 and usage.order N. The next capture
// must not reuse N+1: evict() and list() sort by order, so two rows with one order make "oldest" and "first" undefined.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotStore } from '../../packages/snapshots/store.js';

function memoryDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() };
  const c = (v) => JSON.parse(JSON.stringify(v));
  const state = { killMetaPut: false };
  return { data, state, async get(s, k) { return data[s].has(k) ? c(data[s].get(k)) : null; }, async put(s, v) { if (s === 'meta' && state.killMetaPut) throw new Error('killed before the usage write'); data[s].set(v.id, c(v)); }, async del(s, k) { data[s].delete(k); }, async all(s) { return [...data[s].values()].map(c); } };
}
const orders = (db) => [...db.data.snapshots.values()].map((s) => s.order);

test('a crash between the snapshot row and the usage write does not make the next capture reuse the order', async () => {
  const db = memoryDb();
  const s = createSnapshotStore({ db });
  await s.capture({ stepId: 'a', files: { 'x.js': '1' } });
  db.state.killMetaPut = true;
  await assert.rejects(s.capture({ stepId: 'b', files: { 'x.js': '2' } }), /killed/);
  db.state.killMetaPut = false;
  assert.deepEqual(orders(db).sort(), [1, 2], 'the row from the killed capture is there, usage still says 1');
  assert.equal((await db.get('meta', 'usage')).order, 1);
  await s.capture({ stepId: 'c', files: { 'x.js': '3' } });
  const o = orders(db);
  assert.equal(new Set(o).size, o.length, `orders must be unique: ${o}`);
  assert.deepEqual((await s.list()).map((x) => x.stepId), ['a', 'b', 'c']);
});

test('eviction after such a crash still drops the oldest, not an arbitrary one of two equal orders', async () => {
  const db = memoryDb();
  const s = createSnapshotStore({ db, limits: { totalBytes: 12 } });
  await s.capture({ stepId: 'a', files: { 'x.js': 'aaaaaa' } });
  db.state.killMetaPut = true;
  await assert.rejects(s.capture({ stepId: 'b', files: { 'x.js': 'bbbbbb' } }), /killed/);
  db.state.killMetaPut = false;
  await s.capture({ stepId: 'c', files: { 'x.js': 'cccccc' } });
  assert.deepEqual((await s.list()).map((x) => x.stepId), ['b', 'c'], 'a is the oldest and is the one evicted');
});
