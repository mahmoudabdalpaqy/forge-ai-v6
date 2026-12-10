// tests/persistence/retention-store.test.js
// P8 retention, in the store: the rule runs where the store grows, removes the oldest copies, keeps the way back, and records every
// removal so the panel can say it happened. The line is injected here because a real 48 MiB backup is not something a unit test makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runFold, retainBackups, listBackups, BACKUP_PREFIX, BACKUP_REMOVALS_KEY } from '../../packages/persistence/snapshot-fold.js';
import { memoryTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const lock = { mode: 'read-write' };
const clock = () => { let t = 10000; return () => { t += 1; return t; }; };
const BLOB = 'alpha';
const fixture = () => ({
  blobs: [{ id: hash(BLOB), sha256: hash(BLOB), text: BLOB, bytes: BLOB.length }],
  snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1111, order: 1, entries: [], written: [], deleted: [], created: [], kind: 'step', boundary: null, conversation: null, status: 'complete' }],
  journal: [],
  meta: [],
});

/** One real fold run, so the backup under test is one the product took, not a row shaped by the test. */
async function foldedTarget() {
  const target = memoryTarget();
  await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const out = await runFold({ source: memorySource(fixture()), target, hash, lock, cutover: async () => {}, now: clock() });
  assert.equal(out.state, 'done', 'the fixture folds cleanly');
  const rows = (await target.all('meta')).filter((r) => r.key.startsWith(BACKUP_PREFIX));
  assert.equal(rows.length, 1, 'the fold took exactly one backup');
  return { target, id: rows[0].key.slice(BACKUP_PREFIX.length), bytes: rows[0].value.length };
}

test('over the line, the oldest copy is removed and the removal is recorded with what it freed', async () => {
  const { target, id, bytes } = await foldedTarget();
  const out = await retainBackups(target, hash, [], { limitBytes: 1 });
  assert.deepEqual(out.removed.map((r) => r.id), [id], 'the only copy is over a one-byte line, so it goes');
  assert.equal(out.freed, bytes);
  assert.equal((await target.all('meta')).filter((r) => r.key.startsWith(BACKUP_PREFIX)).length, 0, 'the row is gone from the store');
  const log = JSON.parse((await target.all('meta')).find((r) => r.key === BACKUP_REMOVALS_KEY).value);
  assert.equal(log.length, 1, 'one removal, one entry');
  assert.equal(log[0].removed[0].id, id, 'the entry names the copy that went');
  assert.equal(log[0].freed, bytes, 'and how much it freed');
  assert.ok(Number.isFinite(log[0].at), 'and when');
  const view = await listBackups({ target, hash });
  assert.equal(view.removals.length, 1, 'the panel is handed the record it draws');
});

test('the way back is kept even when it is the only copy and the store is over the line', async () => {
  const { target, id } = await foldedTarget();
  const out = await retainBackups(target, hash, [id], { limitBytes: 1 });
  assert.deepEqual(out.removed, [], 'the protected copy is never removed');
  assert.ok(out.over > 0, 'and the store says it is still over the line');
  assert.equal((await target.all('meta')).filter((r) => r.key.startsWith(BACKUP_PREFIX)).length, 1, 'the copy is still there');
  assert.equal((await listBackups({ target, hash })).removals.length, 0, 'nothing to record, so no line claiming a removal');
});

test('under the line nothing is removed and nothing is recorded', async () => {
  const { target } = await foldedTarget();
  const out = await retainBackups(target, hash, [], { limitBytes: 1024 * 1024 * 1024 });
  assert.deepEqual(out.removed, []);
  assert.equal(out.freed, 0);
  assert.equal((await target.all('meta')).filter((r) => r.key === BACKUP_REMOVALS_KEY).length, 0, 'no log row when nothing was removed');
});
