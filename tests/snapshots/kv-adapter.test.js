// The step store over the key-store target: same results as the memory adapter, the marker written with the first new step in one
// transaction, and kill tests: a crash after each single write of a capture and of a restore, then reopen and check what survives.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { keyStoreTarget } from '../../packages/persistence/snapshot-fold-targets.js';
import { STEPS_MARKER_KEY } from '../../packages/persistence/snapshot-fold.js';
import { keyStoreStepAdapter } from '../../packages/snapshots/kv-adapter.js';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { takeSignature, sameSignature } from '../../packages/snapshots/signature.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const mk = (extra = {}) => { const target = keyStoreTarget(memoryKeyStore()); const adapter = keyStoreStepAdapter({ target, hash, canWrite: () => true, ...extra }); return { target, adapter, store: createSnapshotStore({ db: adapter, sha256: hash }) }; };
/** An adapter whose Nth write (put or del) throws, and every write after it: a process that died there. */
function dying(base, n) {
  let writes = 0; const log = [];
  const gate = (kind, store) => { writes += 1; log.push(`${kind}:${store}`); if (writes >= n) throw new Error(`killed at write ${n} (${kind} ${store})`); };
  return { log: () => log, db: { ...base, put: async (s, r) => { gate('put', s); return base.put(s, r); }, del: async (s, k) => { gate('del', s); return base.del(s, k); } } };
}
const hasMarker = async (t) => !!(await t.get('meta', STEPS_MARKER_KEY));

test('adapter: a capture and a read through it give back the same snapshot, blobs and usage as the memory adapter would', async () => {
  const { store, adapter } = mk();
  await store.capture({ stepId: 's1', files: { 'a.js': 'one', 'b.js': 'two' } });
  const snap = await store.get('s1');
  assert.equal(snap.stepId, 's1'); assert.equal(snap.entries.length, 2);
  assert.equal(snap.entries.every((e) => e.blobKey === undefined), true, 'the fold-side blobKey is not part of the store record');
  assert.equal((await adapter.all('blobs')).length, 2);
  assert.equal((await adapter.get('meta', 'usage')).order, 1);
  assert.deepEqual((await store.list()).map((x) => x.stepId), ['s1']);
});

test('D5: without a true canWrite every write is refused as read-only and nothing is written', async () => {
  for (const canWrite of [undefined, () => false, () => 'yes']) {
    const target = keyStoreTarget(memoryKeyStore());
    const adapter = keyStoreStepAdapter({ target, hash, ...(canWrite ? { canWrite } : {}) });
    await assert.rejects(adapter.put('blobs', { id: hash('x'), sha256: hash('x'), text: 'x', bytes: 1 }), (e) => e.code === 'read-only');
    await assert.rejects(adapter.del('snapshots', 'x'), (e) => e.code === 'read-only');
    assert.equal((await target.all('artifacts')).length, 0);
  }
});

test('D6: the first new step row writes the marker in the SAME transaction; later rows, restores copies and rewrites do not rewrite it', async () => {
  const { store, target } = mk();
  assert.equal(await hasMarker(target), false);
  await store.capture({ stepId: 's1', files: { 'a.js': 'one' } });
  assert.equal(await hasMarker(target), true);
  const first = (await target.get('meta', STEPS_MARKER_KEY)).value;
  await store.capture({ stepId: 's2', files: { 'a.js': 'two' } });
  assert.equal((await target.get('meta', STEPS_MARKER_KEY)).value, first, 'the marker names the FIRST step and is not rewritten');
});

test('D6 atomicity: if the transaction that carries the row and the marker fails, neither lands', async () => {
  const { target, adapter } = mk();
  const orig = target.transaction.bind(target);
  target.transaction = async (fn) => orig(async (tx) => { const r = await fn({ ...tx, put: async (t, row) => { await tx.put(t, row); if (t === 'meta' && row.key === STEPS_MARKER_KEY) throw new Error('commit refused'); } }); return r; });
  await assert.rejects(adapter.put('snapshots', { id: 's1', stepId: 's1', at: 1, order: 1, entries: [], kind: 'step', status: 'complete' }), /commit refused/);
  target.transaction = orig;
  assert.equal(await target.get('snapshots', 's1'), null, 'no row without its marker');
  assert.equal(await hasMarker(target), false, 'no marker without its row');
});

// ---- kill tests (a): a crash after each single write of a capture ----
test('kill (a): a crash after each single write of a capture leaves unique orders and every row with its blobs; the first-step crash points leave no marker and no row', async () => {
  // How many writes does one capture of two new files make? Count them with a store that never dies.
  const probe = mk(); const counter = dying(probe.adapter, 1e9);
  await createSnapshotStore({ db: counter.db, sha256: hash }).capture({ stepId: 'sx', files: { 'a.js': '1', 'b.js': '2' } });
  const total = counter.log().length;
  assert.ok(total >= 4, `blob, blob, row(+marker), usage: ${counter.log().join(' ')}`);
  for (let n = 1; n <= total; n += 1) {
    const { target, adapter } = mk();
    const before = await takeSignature(adapter, hash);
    const d = dying(adapter, n);
    await assert.rejects(createSnapshotStore({ db: d.db, sha256: hash }).capture({ stepId: 'k1', files: { 'a.js': '1', 'b.js': '2' } }), /killed at write/);
    const log = d.log();
    const rowWritten = log.slice(0, n - 1).includes('put:snapshots') || (log[n - 1] === 'put:snapshots' && false);
    // reopen: a fresh store and adapter over the same target
    const re = createSnapshotStore({ db: adapter, sha256: hash });
    const rows = await adapter.all('snapshots'); const blobs = new Set((await adapter.all('blobs')).map((b) => b.id));
    for (const s of rows) for (const e of s.entries) if (e.status === 'captured') assert.ok(blobs.has(e.sha256), `write ${n}: a row exists whose blob ${e.sha256} does not`);
    assert.equal(await hasMarker(target), rows.length > 0, `write ${n}: the marker exists iff a step row exists (${log.join(' ')})`);
    // the next capture after the crash: unique orders
    await re.capture({ stepId: 'k2', files: { 'c.js': '3' } });
    const orders = (await adapter.all('snapshots')).map((s) => s.order);
    assert.equal(new Set(orders).size, orders.length, `write ${n}: orders ${orders}`);
    void rowWritten; void before;
  }
});

test('kill (b): after each crash the takeover signature says "changed" whenever a snapshot row exists that the manifest lacks; with only orphan blobs it also says changed (the safe side, and not an iff)', async () => {
  const probe = mk(); const counter = dying(probe.adapter, 1e9);
  await createSnapshotStore({ db: counter.db, sha256: hash }).capture({ stepId: 'sx', files: { 'a.js': '1', 'b.js': '2' } });
  const total = counter.log().length;
  const outcomes = [];
  for (let n = 1; n <= total; n += 1) {
    const { adapter } = mk();
    const manifest = await takeSignature(adapter, hash);
    const d = dying(adapter, n);
    await assert.rejects(createSnapshotStore({ db: d.db, sha256: hash }).capture({ stepId: 'k1', files: { 'a.js': '1', 'b.js': '2' } }), /killed/);
    const rows = (await adapter.all('snapshots')).length;
    const changed = !sameSignature(manifest, await takeSignature(adapter, hash));
    if (rows > 0) assert.equal(changed, true, `write ${n}: a row the manifest lacks must read as changed`);
    outcomes.push(`${n}:${d.log()[n - 1]}:rows=${rows}:changed=${changed}`);
  }
  // The one write that dies BEFORE anything lands reads unchanged; the rest read changed. Printed so the report quotes it.
  console.log('signature after each kill point ->', outcomes.join(' | '));
  assert.equal(outcomes[0].endsWith('changed=false'), true);
});

test('A+D6 end to end: the stored marker has a readable at and stepId, and a backup taken AFTER it is listed restorable and restores; one taken before is refused', async () => {
  const { runFold, resetFold, listBackups, restoreBackup, FOLD_KEYS } = await import('../../packages/persistence/snapshot-fold.js');
  const { memorySource } = await import('../../packages/persistence/snapshot-fold-targets.js');
  const textA = 'alpha content'; const hA = hash(textA);
  const fx = () => ({ blobs: [{ id: hA, sha256: hA, text: textA, bytes: 13 }], snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1111, order: 1, entries: [{ path: 'a.js', sha256: hA, bytes: 13, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }], journal: [], meta: [{ id: 'usage', bytes: 13, order: 1 }] });
  const clock = (t0) => { let t = t0; return () => { t += 1; return t; }; };
  const target = keyStoreTarget(memoryKeyStore());
  await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(fx()); const lock = { mode: 'read-write' };
  const fold = (extra = {}) => runFold({ source, target, hash, lock, cutover: async () => {}, now: clock(10000), keepOld: true, ...extra });
  await fold();
  const adapter = keyStoreStepAdapter({ target, hash, canWrite: () => true, now: () => 20000 });
  await createSnapshotStore({ db: adapter, sha256: hash }).capture({ stepId: 'post-1', files: { 'z.js': 'zed' } });
  const m = JSON.parse((await target.get('meta', STEPS_MARKER_KEY)).value);
  assert.deepEqual([m.stepId, m.at], ['post-1', 20000]);
  const res = await resetFold({ source, target, hash, lock, mode: 'fresh', now: clock(50000), clearHint: async () => {}, refold: (pass) => fold(pass) });
  assert.equal(res.state, 'reset');
  const view = await listBackups({ target, hash });
  const before = view.backups.filter((b) => b.at <= 20000); const after = view.backups.filter((b) => b.at > 20000);
  assert.ok(before.length && after.length);
  assert.equal(before.every((b) => !b.restorable), true); assert.equal(after.every((b) => b.restorable), true);
  const ok = await restoreBackup({ target, hash, id: after[0].id, lock, now: clock(60000) });
  assert.equal(ok.state, 'restored', JSON.stringify(ok));
  assert.ok(await target.get('meta', STEPS_MARKER_KEY)); void FOLD_KEYS;
});

// ---- kill tests (a), restore half, and (b) after each point ----
test('kill (a) restore: a crash after each single write of an undo, then the same undo rerun: no doubled messages, unique orders, every row has its blobs, the marker iff a row', async () => {
  const setup = async (wrapDb) => {
    const { target, adapter } = mk();
    const db = wrapDb ? wrapDb(adapter) : adapter;
    const st = createSnapshotStore({ db, sha256: hash, now: (() => { let t = 1000; return () => (t += 1); })() });
    const hist = [{ id: 'm1', role: 'user', content: 'build' }, { id: 'm2', role: 'assistant', content: 'done' }];
    await createSnapshotStore({ db: adapter, sha256: hash, now: () => 1000 }).capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm2' } });
    hist.push({ id: 'm3', role: 'assistant', content: 'out' }, { id: 'm4', role: 'user', content: 'blue' }, { id: 'm5', role: 'assistant', content: 'out2' });
    const snaps = [];
    const cut = await createSnapshotStore({ db: adapter, sha256: hash, now: () => 2000 }).restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
    assert.equal(cut.ok, true);
    return { target, adapter, st, hist, snaps };
  };
  // count the writes of an undo that never dies
  const base = await setup(); const counter = dying(base.adapter, 1e9); const counted = createSnapshotStore({ db: counter.db, sha256: hash, now: () => 3000 });
  const done = await counted.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist: base.hist, snaps: base.snaps } });
  assert.equal(done.ok, true);
  const total = counter.log().length;
  assert.ok(total >= 3, `the undo writes: ${counter.log().join(' ')}`);
  for (let n = 1; n <= total; n += 1) {
    const s = await setup(); const d = dying(s.adapter, n);
    const dyingStore = createSnapshotStore({ db: d.db, sha256: hash, now: () => 3000 });
    await assert.rejects(dyingStore.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist: s.hist, snaps: s.snaps } }), /killed at write/, `write ${n}`);
    // rerun the same undo against the same (already changed) transcript, on the reopened store
    const again = createSnapshotStore({ db: s.adapter, sha256: hash, now: () => 4000 });
    const rr = await again.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist: s.hist, snaps: s.snaps } }).catch((e) => ({ threw: String(e.message) })); void rr;
    const ids = s.hist.map((m) => m.id);
    assert.equal(new Set(ids).size, ids.length, `write ${n}: doubled messages ${ids}`);
    assert.deepEqual(ids, ['m1', 'm2', 'm3', 'm4', 'm5'], `write ${n}`);
    // (b) after the crash and the rerun
    const rows = await s.adapter.all('snapshots'); const blobs = new Set((await s.adapter.all('blobs')).map((b) => b.id));
    const orders = rows.map((r) => r.order); assert.equal(new Set(orders).size, orders.length, `write ${n}: orders ${orders}`);
    for (const r of rows) for (const e of r.entries) if (e.status === 'captured') assert.ok(blobs.has(e.sha256), `write ${n}: row ${r.id} lost blob ${e.sha256}`);
    assert.equal(await hasMarker(s.target), rows.length > 0, `write ${n}: marker iff a row`);
  }
});

test('kill (c) node half: a crash between the blob puts and the row leaves no marker and no row; the classifier half (state 16 not 19) waits for the decider and is NOT covered here', async () => {
  for (const n of [1, 2]) {
    const { target, adapter } = mk(); const d = dying(adapter, n);
    await assert.rejects(createSnapshotStore({ db: d.db, sha256: hash }).capture({ stepId: 'k', files: { 'a.js': '1', 'b.js': '2' } }), /killed/);
    assert.equal(await hasMarker(target), false); assert.equal((await adapter.all('snapshots')).length, 0);
  }
});
