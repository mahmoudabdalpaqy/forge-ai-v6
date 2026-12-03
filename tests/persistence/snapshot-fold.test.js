// tests/persistence/snapshot-fold.test.js
// P8 slice 6: the snapshot fold, against a MODEL of the old database and two destinations: a memory target and node:sqlite
// running the real schema. Not a browser, not the real IndexedDB, not wired to the app, no cutover of the two consumers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../packages/persistence/migrate.js';
import { runFold, checkRollback, mapRecord, canonicalJson, recordChecksum, storeChecksum, FOLD_KEYS } from '../../packages/persistence/snapshot-fold.js';
import { memoryTarget, sqlTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const textA = 'alpha content';
const textB = 'beta ünï ✓';
const hA = hash(textA);
const hB = hash(textB);

const fixture = () => ({
  blobs: [
    { id: hA, sha256: hA, text: textA, bytes: Buffer.byteLength(textA) },
    { id: hB, sha256: hB, text: textB, bytes: Buffer.byteLength(textB) },
  ],
  snapshots: [
    { id: 'step-1', stepId: 'step-1', at: 1111, order: 1, entries: [{ path: 'a.js', sha256: hA, bytes: 13, status: 'captured' }, { path: 'big.bin', sha256: null, bytes: 99, status: 'not-captured', reason: 'file-too-large' }], written: [{ path: 'a.js', sha256: hB }], deleted: [], created: [], kind: 'step', boundary: null, conversation: null, status: 'incomplete' },
    { id: 'step-2', stepId: 'step-2', at: 2222, order: 2, entries: [{ path: 'b.js', sha256: hB, bytes: 12, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: { messageId: 'm1' }, conversation: null, status: 'complete' },
  ],
  journal: [{ id: 'step-1:1500', stepId: 'step-1', at: 1500, scope: 'files', restored: ['a.js'], removed: [], refused: [], dropped: { count: 0, ids: [] }, returned: { count: 0, ids: [] }, before: 'before-restore:step-1' }],
  meta: [{ id: 'usage', bytes: 25, order: 2 }],
});

function sqliteDriver() {
  const db = new DatabaseSync(':memory:');
  migrate({ raw: db, exec: (sql) => { const st = db.prepare(sql); const cols = st.columns().map((c) => c.name); return [{ columns: cols, values: st.all().map((r) => cols.map((c) => r[c])) }]; } });
  return { exec: (sql) => db.exec(sql), run: (sql, p) => db.prepare(sql).run(...p), all: (sql, p) => db.prepare(sql).all(...p) };
}
const TARGETS = [['memory', () => memoryTarget()], ['sqlite', () => sqlTarget(sqliteDriver())]];

const clock = () => { let t = 10000; return () => { t += 1; return t; }; };
const markMigrated = (target, state = 'complete') => target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state }) }));
const metaKeys = async (target) => (await target.all('meta')).map((r) => r.key).sort();
const lock = { mode: 'read-write' };

async function rig(make, opts = {}) {
  const target = make();
  if (opts.migration !== null) await markMigrated(target, opts.migration || 'complete');
  const source = memorySource(opts.stores || fixture());
  const calls = { cutover: 0 };
  const cutover = opts.cutover || (async () => { calls.cutover += 1; });
  const go = (extra = {}) => runFold({ source, target, hash, lock, cutover, now: clock(), ...extra });
  return { target, source, calls, go, cutover };
}
/** The rows the fold should leave in the target for the given source records. */
const expectedRows = (stores) => {
  const out = { artifacts: new Map(), snapshots: new Map(), restoreLog: new Map(), meta: new Map() };
  for (const [store, recs] of Object.entries(stores)) for (const r of recs) { const m = mapRecord(hash, store, r); out[m.table].set(m.pk, m.row); }
  return out;
};
async function assertTargetMatches(target, stores) {
  const want = expectedRows(stores);
  const norm = (rows) => rows.map((r) => ({ ...r })).sort((a, b) => (a.key || a.step_id || a.id).localeCompare(b.key || b.step_id || b.id));
  const artifacts = (await target.all('artifacts')).filter((r) => r.key.startsWith('snapshot:')).map(({ created_at, ...r }) => r);
  assert.deepEqual(norm(artifacts), norm([...want.artifacts.values()].map((r) => ({ ...r }))));
  assert.deepEqual(norm(await target.all('snapshots')), norm([...want.snapshots.values()]));
  assert.deepEqual(norm(await target.all('restoreLog')), norm([...want.restoreLog.values()]));
  const metas = (await target.all('meta')).filter((r) => r.key.startsWith('snapshot:'));
  assert.deepEqual(norm(metas), norm([...want.meta.values()]));
}
const crashAt = (name) => { let fired = false; return (n) => { if (n === name && !fired) { fired = true; throw new Error(`crash@${name}`); } }; };

// ---------- not engine-specific: the definitions ----------
test('checksum definition: pinned to a value computed here from the definition, independent of key order, sensitive to the blob bytes', () => {
  const part = (s) => `${s.length}:${s}`;
  const json = '{"a":1,"b":[2,3]}';
  assert.equal(recordChecksum(hash, 'k', json, 'blob'), hash(part('k') + part(json) + part('blob')));
  assert.equal(canonicalJson({ b: [2, 3], a: 1 }), json);
  assert.equal(canonicalJson({ z: { y: 1, x: 2 }, a: undefined }), '{"z":{"x":2,"y":1}}');
  assert.notEqual(recordChecksum(hash, 'k', json, 'blob'), recordChecksum(hash, 'k', json, 'blob2'));
  assert.notEqual(recordChecksum(hash, 'k', json, ''), recordChecksum(hash, 'k', '{"a":1,"b":[2,4]}', ''));
  // a key can't run into the json: 'ab'+'c' vs 'a'+'bc'
  assert.notEqual(recordChecksum(hash, 'ab', 'c', ''), recordChecksum(hash, 'a', 'bc', ''));
  assert.equal(storeChecksum(hash, ['b', 'a', 'c']), hash('a\nb\nc'));
  assert.equal(storeChecksum(hash, ['c', 'a', 'b']), storeChecksum(hash, ['b', 'c', 'a']));
});

test('mapping: keys are rewritten from the hash, blobKey is added to captured entries only, the restore record goes to restoreLog', () => {
  const f = fixture();
  const b = mapRecord(hash, 'blobs', f.blobs[0]);
  assert.equal(b.table, 'artifacts'); assert.equal(b.pk, `snapshot:${hA}`);
  const s = mapRecord(hash, 'snapshots', f.snapshots[0]);
  const files = JSON.parse(s.row.files);
  assert.equal(files.entries[0].blobKey, `snapshot:${hA}`);
  assert.equal(files.entries[1].blobKey, undefined, 'a not-captured entry has no blob to point at');
  assert.deepEqual(s.row.created_at, 1111);
  assert.equal(mapRecord(hash, 'journal', f.journal[0]).table, 'restoreLog');
  assert.equal(mapRecord(hash, 'meta', f.meta[0]).pk, 'snapshot:usage');
  assert.throws(() => mapRecord(hash, 'blobs', { ...f.blobs[0], id: 'x' }), /does not hash to its own name/);
  assert.throws(() => mapRecord(hash, 'blobs', { ...f.blobs[0], text: 'changed' }), /does not hash to its own name/);
  assert.throws(() => mapRecord(hash, 'snapshots', { ...f.snapshots[0], at: 2 ** 53 }), /safe integer/);
});

// ---------- every behaviour, on both destinations ----------
for (const [tname, make] of TARGETS) {
  const T = (name, fn) => test(`${tname}: ${name}`, fn);

  T('the whole fold: copies all four stores, verifies, backs up, completes, deletes, cleans, in that order', async () => {
    const r = await rig(make);
    const log = [];
    const res = await r.go({ hook: async (n) => {
      log.push(n);
      if (n === 'after-verify') assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
      if (n === 'after-backup') { assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null); assert.equal(await r.source.exists(), true); }
      if (n === 'after-complete') assert.equal(await r.source.exists(), true, 'the old database is still there when complete is written');
      if (n === 'after-delete') { assert.ok(await r.target.get('meta', FOLD_KEYS.complete)); assert.equal(await r.target.get('meta', FOLD_KEYS.cleaned), null); }
    } });
    assert.equal(res.state, 'done'); assert.equal(res.note, 'deleted');
    assert.deepEqual(log.filter((n) => !n.startsWith('after-store')), ['after-copy', 'after-cutover', 'after-seal', 'after-verify', 'after-backup', 'after-complete', 'after-delete']);
    assert.equal(r.source.state.deleted, true);
    await assertTargetMatches(r.target, fixture());
    const keys = await metaKeys(r.target);
    for (const k of ['fold:started', 'fold:store:blobs', 'fold:store:snapshots', 'fold:store:journal', 'fold:store:meta', 'fold:complete', 'fold:cleaned', 'lastBackup', 'snapshot:usage', 'migration']) assert.ok(keys.includes(k), k);
    assert.ok(keys.some((k) => k.startsWith('backup:pre-fold-')));
  });

  T('an old database that is already gone after fold.complete is a finished fold, not an error', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-delete') }), /crash@after-delete/);
    assert.equal(r.source.state.deleted, true);
    const res = await r.go();
    assert.equal(res.state, 'done'); assert.equal(res.note, 'old-database-was-absent');
    assert.ok(await r.target.get('meta', FOLD_KEYS.cleaned));
    assert.equal((await r.go()).note, 'already-cleaned');
  });

  T('an old database that is gone before fold.complete is refused: nothing proves the copy', async () => {
    const r = await rig(make);
    r.source.state.deleted = true;
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['refused', 'source-missing']);
  });

  const WINDOWS = ['after-store:blobs', 'after-store:snapshots', 'after-store:journal', 'after-store:meta', 'after-copy', 'after-cutover', 'after-seal', 'after-verify', 'after-backup', 'after-complete', 'after-delete'];
  for (const w of WINDOWS) {
    T(`a crash at ${w} resumes and finishes`, async () => {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt(w) }), new RegExp(`crash@${w}`));
      const res = await r.go();
      assert.equal(res.state, 'done');
      assert.equal(r.source.state.deleted, true);
      await assertTargetMatches(r.target, fixture());
      assert.equal(r.calls.cutover, w === 'after-cutover' ? 2 : 1, 'the cutover runs once, and again only when the crash came before the seal');
      assert.ok(await r.target.get('meta', FOLD_KEYS.complete));
      assert.ok(await r.target.get('meta', FOLD_KEYS.cleaned));
    });
  }

  T('a store whose source changed after it was copied is redone, not skipped; a removed record is removed', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-copy') }), /crash@after-copy/);
    const changed = fixture();
    changed.snapshots[0] = { ...changed.snapshots[0], status: 'complete', at: 1112 };
    r.source.forceWrite('snapshots', changed.snapshots[0]);
    r.source.forceRemove('journal', 'step-1:1500');
    changed.journal = [];
    const t2 = textA + ' v2'; const h2 = hash(t2);
    r.source.forceWrite('blobs', { id: h2, sha256: h2, text: t2, bytes: Buffer.byteLength(t2) });
    changed.blobs.push({ id: h2, sha256: h2, text: t2, bytes: Buffer.byteLength(t2) });
    assert.equal((await r.go()).state, 'done');
    await assertTargetMatches(r.target, changed);
  });

  T('a write that lands between the copy and the cutover is found by the verification after the seal', async () => {
    const r = await rig(make);
    const late = { id: 'step-3', stepId: 'step-3', at: 3333, order: 3, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' };
    const res = await r.go({ hook: async (n) => { if (n === 'after-copy') await r.source.write('snapshots', late); } });
    assert.equal(res.state, 'done'); assert.ok(res.passes >= 2, 'the first verification pass redid a store');
    const want = fixture(); want.snapshots.push(late);
    await assertTargetMatches(r.target, want);
  });

  T('a write from a window that never saw the seal is caught by the verification, and fold.complete waits for a pass that finds nothing', async () => {
    const r = await rig(make);
    const late = { id: 'step-9', stepId: 'step-9', at: 9, order: 9, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' };
    let completeSeenAtVerifyStart = 'unset';
    const res = await r.go({ hook: async (n) => {
      if (n === 'after-seal') { r.source.forceWrite('snapshots', late); completeSeenAtVerifyStart = await r.target.get('meta', FOLD_KEYS.complete); }
    } });
    assert.equal(completeSeenAtVerifyStart, null);
    assert.equal(res.state, 'done');
    const want = fixture(); want.snapshots.push(late);
    await assertTargetMatches(r.target, want);
  });

  T('a source that keeps changing never completes and never deletes: unstable', async () => {
    const r = await rig(make);
    let n = 0;
    const real = r.source.readStore.bind(r.source);
    r.source.readStore = async (name) => { if (r.source.state.sealed && name === 'snapshots') { n += 1; r.source.forceWrite('snapshots', { id: `drift-${n}`, stepId: `drift-${n}`, at: n, order: 10 + n, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }); } return real(name); };
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['unstable', 'fold:unstable']);
    assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
    assert.equal(r.source.state.deleteCalls, 0);
    assert.ok(!(await metaKeys(r.target)).some((k) => k.startsWith('backup:')), 'no backup before the proof');
  });

  T('a seal that was not recorded stops the fold before it completes or deletes', async () => {
    const r = await rig(make);
    r.source.writeSeal = async () => {};
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['refused', 'seal-missing']);
    assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('a failed cutover leaves the old store unsealed, undeleted and uncompleted; the cutover only runs after every store is copied', async () => {
    let seenAtCutover = null;
    const r = await rig(make);
    const res = await r.go({ cutover: async () => { seenAtCutover = await metaKeys(r.target); throw new Error('consumer switch failed'); } });
    assert.deepEqual([res.state, res.reason], ['refused', 'cutover-failed']);
    for (const s of ['blobs', 'snapshots', 'journal', 'meta']) assert.ok(seenAtCutover.includes(`fold:store:${s}`), `${s} was copied before the cutover`);
    assert.equal(r.source.state.sealed, false);
    assert.equal(r.source.state.deleteCalls, 0);
    assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
  });

  T('no cutover supplied: refused, nothing read, nothing written', async () => {
    const r = await rig(make);
    const res = await runFold({ source: r.source, target: r.target, hash, lock, now: clock() });
    assert.deepEqual([res.state, res.reason], ['refused', 'no-cutover']);
    assert.equal(r.source.state.reads, 0);
  });

  T('fold-precondition: a missing, declined or unfinished migration is refused with nothing read and nothing written', async () => {
    for (const state of [null, 'declined', 'running']) {
      const r = await rig(make, { migration: state === null ? null : state });
      const before = await metaKeys(r.target);
      const res = await r.go();
      assert.deepEqual([res.state, res.reason], ['refused', 'fold-precondition'], String(state));
      assert.deepEqual(await metaKeys(r.target), before);
      assert.equal(r.source.state.reads, 0); assert.equal(r.source.state.deleteCalls, 0);
      assert.equal((await r.target.all('snapshots')).length, 0);
    }
  });

  T('a second window that does not hold the instance lock does not fold', async () => {
    const r = await rig(make);
    const res = await r.go({ lock: { mode: 'read-only' } });
    assert.deepEqual([res.state, res.reason], ['refused', 'not-the-writer']);
    assert.equal(r.source.state.reads, 0);
    assert.equal((await r.go({ lock: null })).reason, 'not-the-writer');
  });

  T('any open connection to the old database: the fold refuses to start, before it writes anything', async () => {
    const r = await rig(make);
    const close = r.source.connect();
    const before = await metaKeys(r.target);
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['refused', 'open-connection']);
    assert.deepEqual(await metaKeys(r.target), before);
    assert.equal(r.source.state.reads, 0); assert.equal(r.calls.cutover, 0);
    close();
    assert.equal((await r.go()).state, 'done');
  });

  T('a connection that opens after the start blocks the delete: a named state, not a hang and not a success; closing it lets a resume finish', async () => {
    const r = await rig(make);
    let close = () => {};
    const res = await r.go({ hook: (n) => { if (n === 'after-complete') close = r.source.connect(); } });
    assert.deepEqual([res.state, res.reason], ['blocked', 'close-other-window']);
    assert.equal(await r.target.get('meta', FOLD_KEYS.cleaned), null);
    assert.equal(r.source.state.deleted, false);
    close();
    const done = await r.go();
    assert.deepEqual([done.state, done.note], ['done', 'deleted']);
    await assertTargetMatches(r.target, fixture());
  });

  T('after fold.complete the delete is still preceded by a fresh proof: a damaged destination is repaired first, not trusted', async () => {
    const r = await rig(make);
    let close = () => {};
    await r.go({ hook: (n) => { if (n === 'after-complete') close = r.source.connect(); } });
    // fold.complete is recorded, the old database is still there; now the destination is damaged
    await r.target.transaction((tx) => tx.put('snapshots', { step_id: 'step-1', created_at: 1111, files: '{"tampered":true}', bytes: 0 }));
    close();
    const res = await r.go();
    assert.equal(res.state, 'done');
    await assertTargetMatches(r.target, fixture());
  });

  T('a blob whose name, hash and bytes disagree is refused before anything is written, and the old database survives', async () => {
    const f = fixture(); f.blobs[0] = { ...f.blobs[0], text: 'not what the hash says' };
    const r = await rig(make, { stores: f });
    await assert.rejects(r.go(), /does not hash to its own name/);
    assert.equal((await r.target.all('artifacts')).length, 0);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('a snapshot that names a blob nobody holds aborts the fold (fold:missing-blob); no snapshot is copied, nothing is deleted', async () => {
    const f = fixture(); f.blobs.pop();
    const r = await rig(make, { stores: f });
    await assert.rejects(r.go(), (e) => e.code === 'fold:missing-blob');
    assert.equal((await r.target.all('snapshots')).length, 0);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('a store is copied with its progress record in the same transaction: a failed progress write leaves no rows behind', async () => {
    const r = await rig(make);
    const real = r.target.transaction.bind(r.target);
    r.target.transaction = (fn) => real((tx) => fn({ ...tx, put: async (t, row) => { if (row.key === FOLD_KEYS.store('snapshots')) throw new Error('disk full'); return tx.put(t, row); } }));
    await assert.rejects(r.go(), /disk full/);
    assert.equal((await r.target.all('snapshots')).length, 0, 'no snapshot rows without their record');
    assert.equal(await r.target.get('meta', FOLD_KEYS.store('snapshots')), null);
    assert.ok(await r.target.get('meta', FOLD_KEYS.store('blobs')), 'the earlier store keeps its own complete copy');
    assert.ok((await r.target.all('artifacts')).length > 0);
  });

  T('the restore log stays separate from the event journal, and nothing outside the fold namespace is touched', async () => {
    const f = fixture(); f.meta.push({ id: 'backup:evil', bytes: 1, order: 1 });
    const r = await rig(make, { stores: f });
    await r.target.transaction(async (tx) => {
      await tx.put('meta', { key: 'journal', value: 'EVENT-JOURNAL-BYTES' });
      await tx.put('meta', { key: 'backup:earlier', value: '{"kind":"migration","at":1,"checksum":"c","body":"b"}' });
      await tx.put('artifacts', { key: 'sha-run-artifact', sha256: 'x', text: 'run artifact', size: 12, created_at: 1 });
    });
    assert.equal((await r.go()).state, 'done');
    assert.equal((await r.target.get('meta', 'journal')).value, 'EVENT-JOURNAL-BYTES');
    assert.equal((await r.target.get('meta', 'backup:earlier')).value, '{"kind":"migration","at":1,"checksum":"c","body":"b"}');
    assert.ok(await r.target.get('artifacts', 'sha-run-artifact'));
    assert.ok(await r.target.get('meta', 'snapshot:backup:evil'), 'a source id that looks like a reserved key lands under snapshot:');
    assert.equal(await r.target.get('meta', 'backup:evil'), null);
    const restore = await r.target.all('restoreLog');
    assert.equal(restore.length, 1);
    assert.equal(JSON.parse(restore[0].record).stepId, 'step-1');
  });

  T('the pre-fold backup holds the snapshot and restore-log rows, reads back, is pointed at by lastBackup, and exists before the delete', async () => {
    const r = await rig(make);
    let backupAtHook = null;
    const res = await r.go({ hook: async (n) => { if (n === 'after-complete') backupAtHook = (await metaKeys(r.target)).filter((k) => k.startsWith('backup:')); } });
    assert.equal(backupAtHook.length, 1);
    const entry = JSON.parse((await r.target.get('meta', `backup:${res.backupId}`)).value);
    assert.equal(entry.kind, 'pre-fold');
    assert.equal(entry.checksum, hash(entry.body));
    const body = JSON.parse(entry.body);
    assert.deepEqual(body.snapshots.map((s) => s.step_id).sort(), ['step-1', 'step-2']);
    assert.equal(body.restoreLog.length, 1);
    assert.equal(body.artifacts.length, 2);
    const last = JSON.parse((await r.target.get('meta', 'lastBackup')).value);
    assert.deepEqual([last.id, last.kind], [res.backupId, 'pre-fold']);
  });

  T('backups are write-once: an existing backup with the same id and different content stops the fold before complete and before the delete', async () => {
    const r = await rig(make);
    const first = await r.go();
    assert.equal(first.state, 'done');
    // same stores, a fresh target that already holds a conflicting backup of the same id
    const r2 = await rig(make);
    await r2.target.transaction((tx) => tx.put('meta', { key: `backup:${first.backupId}`, value: '{"kind":"pre-fold","at":1,"checksum":"different","body":"x"}' }));
    await assert.rejects(r2.go(), (e) => e.code === 'fold:backup-exists');
    assert.equal(await r2.target.get('meta', FOLD_KEYS.complete), null);
    assert.equal(r2.source.state.deleteCalls, 0);
    assert.equal(JSON.parse((await r2.target.get('meta', `backup:${first.backupId}`)).value).checksum, 'different', 'the old backup is untouched');
  });

  T('a backup that cannot be written stops the fold: not completed, not deleted', async () => {
    const r = await rig(make);
    const real = r.target.transaction.bind(r.target);
    r.target.transaction = (fn) => real((tx) => fn({ ...tx, insert: async (t, row) => { if (row.key.startsWith('backup:')) throw new Error('quota'); return tx.insert(t, row); } }));
    await assert.rejects(r.go(), /quota/);
    assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('a flush that fails once the completion is written stops the fold before the delete', async () => {
    const r = await rig(make);
    const real = r.target.flush.bind(r.target);
    r.target.flush = async () => { if (await r.target.get('meta', FOLD_KEYS.complete)) throw new Error('flush failed'); return real(); };
    await assert.rejects(r.go(), /flush failed/);
    assert.equal(r.source.state.deleteCalls, 0);
    assert.equal(r.source.state.deleted, false);
  });

  T('rollback: a backup from before the fold is refused and the fold backup is offered; one taken after, and the fold backup itself, are allowed', async () => {
    const r = await rig(make);
    const body = (at, kind) => JSON.stringify({ kind, at, checksum: 'c', body: 'b' });
    assert.deepEqual(await checkRollback(r.target, 'nope'), { ok: false, reason: 'no-such-backup' });
    await r.target.transaction(async (tx) => {
      await tx.put('meta', { key: 'backup:old', value: body(5, 'migration') });
    });
    assert.deepEqual(await checkRollback(r.target, 'old'), { ok: true }, 'no fold has started: nothing to refuse');
    const res = await r.go();
    assert.deepEqual(await checkRollback(r.target, 'old'), { ok: false, reason: 'rollback-predates-fold', offer: res.backupId });
    const started = JSON.parse((await r.target.get('meta', FOLD_KEYS.started)).value).at;
    await r.target.transaction(async (tx) => {
      await tx.put('meta', { key: 'backup:tie', value: body(started, 'manual') });
      await tx.put('meta', { key: 'backup:after', value: body(started + 1000, 'manual') });
    });
    assert.equal((await checkRollback(r.target, 'tie')).reason, 'rollback-predates-fold', 'the same millisecond counts as before');
    assert.deepEqual(await checkRollback(r.target, 'after'), { ok: true });
    assert.deepEqual(await checkRollback(r.target, res.backupId), { ok: true });
  });

  T('a backup that does not read back as written stops the fold (fold:backup-unreadable): not completed, not deleted', async () => {
    const r = await rig(make);
    const real = r.target.get.bind(r.target);
    r.target.get = async (t, pk) => { const row = await real(t, pk); if (t === 'meta' && pk.startsWith('backup:') && row) return { ...row, value: row.value.replace('"body":"', '"body":"X') }; return row; };
    await assert.rejects(r.go(), (e) => e.code === 'fold:backup-unreadable');
    assert.equal(await real('meta', FOLD_KEYS.complete), null);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('the fold backup is allowed for rollback even when the clock gave it the same millisecond as the fold start', async () => {
    const r = await rig(make);
    const res = await r.go({ now: () => 5000 });
    assert.deepEqual(await checkRollback(r.target, res.backupId), { ok: true });
  });

  T('a delete that finds the old database already absent is recorded as such, not as a delete this fold did', async () => {
    const r = await rig(make);
    const real = r.source.deleteDatabase.bind(r.source);
    r.source.deleteDatabase = async () => { await real(); return 'absent'; };
    const res = await r.go();
    assert.equal(res.note, 'old-database-was-absent');
    assert.equal(JSON.parse((await r.target.get('meta', FOLD_KEYS.cleaned)).value).note, 'old-database-was-absent');
  });

  T('the integer policy holds at the bind: a timestamp past 2^53 refuses the fold and writes no snapshot', async () => {
    const f = fixture(); f.snapshots[0] = { ...f.snapshots[0], at: 2 ** 53 + 2 };
    const r = await rig(make, { stores: f });
    await assert.rejects(r.go(), /safe integer/);
    assert.equal((await r.target.all('snapshots')).length, 0);
    assert.equal(r.source.state.deleteCalls, 0);
  });
}

// ---------- the model and the memory target's own properties ----------
test('the source model refuses a write through the old code path after the seal (a property of the MODEL, not of idb.js)', async () => {
  const s = memorySource(fixture());
  await s.write('meta', { id: 'usage', bytes: 1, order: 1 });
  await s.writeSeal();
  await assert.rejects(s.write('meta', { id: 'usage', bytes: 2, order: 2 }), (e) => e.code === 'sealed');
  await assert.rejects(s.remove('meta', 'usage'), (e) => e.code === 'sealed');
});

test('memory: only what was flushed survives a kill, and the fold flushes after every commit it relies on', async () => {
  const r = await rig(() => memoryTarget());
  const seen = {};
  await r.go({ hook: async (n) => {
    const k = r.target.killed();
    if (n.startsWith('after-store:') && !seen[n]) { seen[n] = true; assert.ok(await k.get('meta', FOLD_KEYS.store(n.split(':')[1])), `${n}: progress is durable`); }
    if (n === 'after-backup') assert.ok(await k.get('meta', 'lastBackup'), 'the backup pointer is durable before complete');
    if (n === 'after-complete') assert.ok(await k.get('meta', FOLD_KEYS.complete), 'fold.complete is durable before the delete');
    if (n === 'after-delete') assert.ok(await k.get('meta', FOLD_KEYS.complete));
  } });
  assert.ok(await r.target.killed().get('meta', FOLD_KEYS.cleaned), 'cleaned is durable at the end');
  // a real kill: drop everything unflushed in the middle and resume on the survivor
  const r2 = await rig(() => memoryTarget());
  await assert.rejects(r2.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
  const survivor = r2.target.killed();
  const res = await runFold({ source: r2.source, target: survivor, hash, lock, cutover: async () => {}, now: clock() });
  assert.equal(res.state, 'done');
  await assertTargetMatches(survivor, fixture());
});
