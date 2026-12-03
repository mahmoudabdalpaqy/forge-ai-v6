// tests/persistence/fold-keepold.test.js
// P9: the old store is kept, sealed, forever (design R1). keepOld is written into the complete row and enforced inside the delete
// step itself, so a later resume that was called without the option still cannot delete. Same targets as snapshot-fold.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../packages/persistence/migrate.js';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { runFold, listBackups, FOLD_KEYS } from '../../packages/persistence/snapshot-fold.js';
import { memoryTarget, sqlTarget, keyStoreTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const textA = 'alpha content';
const hA = hash(textA);
const fixture = () => ({
  blobs: [{ id: hA, sha256: hA, text: textA, bytes: Buffer.byteLength(textA) }],
  snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1111, order: 1, entries: [{ path: 'a.js', sha256: hA, bytes: 13, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }],
  journal: [],
  meta: [{ id: 'usage', bytes: 13, order: 1 }],
});
function sqliteDriver() {
  const db = new DatabaseSync(':memory:');
  migrate({ raw: db, exec: (sql) => { const st = db.prepare(sql); const cols = st.columns().map((c) => c.name); return [{ columns: cols, values: st.all().map((r) => cols.map((c) => r[c])) }]; } });
  return { exec: (sql) => db.exec(sql), run: (sql, p) => db.prepare(sql).run(...p), all: (sql, p) => db.prepare(sql).all(...p) };
}
const TARGETS = [['memory', () => memoryTarget()], ['sqlite', () => sqlTarget(sqliteDriver())], ['keystore', () => keyStoreTarget(memoryKeyStore())]];
const clock = () => { let t = 10000; return () => { t += 1; return t; }; };
const lock = { mode: 'read-write' };
const crashAt = (name) => { let fired = false; return (n) => { if (n === name && !fired) { fired = true; throw new Error(`crash@${name}`); } }; };
async function rig(make) {
  const target = make();
  await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(fixture());
  const go = (extra = {}) => runFold({ source, target, hash, lock, cutover: async () => {}, now: clock(), ...extra });
  return { target, source, go };
}
const completeRow = async (target) => { const r = await target.get('meta', FOLD_KEYS.complete); return r ? JSON.parse(r.value) : null; };

for (const [tname, make] of TARGETS) {
  const T = (name, fn) => test(`${tname}: ${name}`, fn);

  T('keepOld: the fold completes, the old store stays sealed and undeleted, and the complete row says so', async () => {
    const r = await rig(make);
    const res = await r.go({ keepOld: true });
    assert.equal(res.state, 'done'); assert.equal(res.note, 'kept-old');
    assert.equal(r.source.state.deleteCalls, 0, 'deleteDatabase was never called');
    assert.equal(r.source.state.deleted, false);
    assert.equal(await r.source.isSealed(), true);
    assert.equal((await completeRow(r.target)).keepOld, true);
    assert.equal(await r.target.get('meta', FOLD_KEYS.cleaned), null, 'cleaned means the old copy is gone; it is not');
    assert.equal((await listBackups({ target: r.target, hash })).fold, 'done');
  });

  T('a rerun called WITHOUT keepOld still keeps: the row decides, not the option', async () => {
    const r = await rig(make);
    await r.go({ keepOld: true });
    const again = await r.go();
    assert.equal(again.state, 'done'); assert.equal(again.note, 'kept-old');
    assert.equal(r.source.state.deleteCalls, 0);
    assert.equal(r.source.state.deleted, false);
  });

  T('a crash after complete, then a resume that forgot the option, still keeps', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ keepOld: true, hook: crashAt('after-complete') }), /crash@after-complete/);
    const res = await r.go();
    assert.equal(res.note, 'kept-old');
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('a complete row written without keepOld is upgraded by a run that asks for it, before any delete', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-complete') }), /crash@after-complete/);
    assert.equal((await completeRow(r.target)).keepOld, undefined);
    const res = await r.go({ keepOld: true });
    assert.equal(res.note, 'kept-old');
    assert.equal((await completeRow(r.target)).keepOld, true);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('without keepOld nothing changed: the old database is deleted as before', async () => {
    const r = await rig(make);
    const res = await r.go();
    assert.equal(res.note, 'deleted');
    assert.equal(r.source.state.deleted, true);
    assert.equal((await completeRow(r.target)).keepOld, undefined);
  });
}
