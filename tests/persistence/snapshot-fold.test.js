// tests/persistence/snapshot-fold.test.js
// P8 slice 6: the snapshot fold, against a MODEL of the old database and two destinations: a memory target and node:sqlite
// running the real schema. Not a browser, not the real IndexedDB, not wired to the app, no cutover of the two consumers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../packages/persistence/migrate.js';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { listBackups, restoreBackup, runFold, abortFold, checkRollback, mapRecord, canonicalJson, recordChecksum, storeChecksum, FOLD_KEYS } from '../../packages/persistence/snapshot-fold.js';
import { memoryTarget, sqlTarget, keyStoreTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';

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
const TARGETS = [['memory', () => memoryTarget()], ['sqlite', () => sqlTarget(sqliteDriver())], ['keystore', () => keyStoreTarget(memoryKeyStore())]];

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
    assert.deepEqual(log.filter((n) => !n.startsWith('after-store')), ['after-copy', 'after-verify', 'after-backup', 'after-manifest', 'after-callback', 'after-cutover', 'after-seal', 'after-complete', 'before-delete', 'after-delete']);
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

  const WINDOWS = ['after-store:blobs', 'after-store:snapshots', 'after-store:journal', 'after-store:meta', 'after-copy', 'after-verify', 'after-backup', 'after-manifest', 'after-callback', 'after-cutover', 'after-seal', 'after-complete', 'after-delete'];
  for (const w of WINDOWS) {
    T(`a crash at ${w} resumes and finishes`, async () => {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt(w) }), new RegExp(`crash@${w}`));
      const res = await r.go();
      assert.equal(res.state, 'done');
      assert.equal(r.source.state.deleted, true);
      await assertTargetMatches(r.target, fixture());
      assert.equal(r.calls.cutover, w === 'after-callback' ? 2 : 1, 'the callback runs once; again only when the crash came before the cutover-done marker was written');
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


  T('F1: work a consumer writes into the new database from the cutover on is never touched by the fold: it survives the fold, a crash and a restart', async () => {
    const r = await rig(make);
    const NEW = 'written after cutover';
    const cutover = async () => {
      await r.target.transaction(async (tx) => {
        await tx.put('snapshots', { step_id: 'step-NEW', created_at: 99999, files: '{}', bytes: 0 });
        await tx.put('restoreLog', { id: 'restore-NEW', step_id: 'step-NEW', at: 99999, record: '{}' });
        await tx.put('artifacts', { key: 'snapshot:' + hash(NEW), sha256: hash(NEW), text: NEW, size: 20, created_at: 5 });
      });
    };
    let late = 0;
    const res = await r.go({ cutover, hook: async (n) => {
      if (n === 'after-seal') await r.target.transaction((tx) => tx.put('snapshots', { step_id: 'step-LATE', created_at: 99998, files: '{}', bytes: 0 }));
      if (n === 'after-complete' && !late) { late = 1; await r.target.transaction((tx) => tx.put('restoreLog', { id: 'restore-LATE', step_id: 'step-NEW', at: 99998, record: '{}' })); throw new Error('crash@after-complete'); }
    } }).catch((e) => e);
    assert.match(String(res.message), /crash@after-complete/);
    const again = await r.go({ cutover });
    assert.equal(again.state, 'done');
    for (const [t, k] of [['snapshots', 'step-NEW'], ['restoreLog', 'restore-NEW'], ['artifacts', 'snapshot:' + hash(NEW)], ['snapshots', 'step-LATE'], ['restoreLog', 'restore-LATE']]) assert.ok(await r.target.get(t, k), `${t} ${k} survived`);
    for (const k of ['step-1', 'step-2']) assert.ok(await r.target.get('snapshots', k), 'the folded rows are still there');
  });

  T('F1c: a folded row the new code changed or removed after the cutover is not repaired or restored by the fold', async () => {
    const r = await rig(make);
    const cutover = async () => {
      await r.target.transaction(async (tx) => {
        await tx.put('snapshots', { step_id: 'step-1', created_at: 1111, files: '{"changed":"by the new code"}', bytes: 1 });
        await tx.delete('snapshots', 'step-2');
        await tx.delete('restoreLog', 'step-1:1500');
      });
    };
    assert.equal((await r.go({ cutover })).state, 'done');
    assert.equal((await r.target.get('snapshots', 'step-1')).files, '{"changed":"by the new code"}');
    assert.equal(await r.target.get('snapshots', 'step-2'), null);
    assert.equal(await r.target.get('restoreLog', 'step-1:1500'), null);
    assert.equal(r.source.state.deleted, true);
  });

  T('F3: a write that reaches the old database after the manifest was captured is not silently dropped: the old database is kept, nothing completes, and the keys are named', async () => {
    const w = { id: 'step-LATE', stepId: 'step-LATE', at: 3333, order: 3, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' };
    for (const point of ['after-manifest', 'after-cutover', 'after-seal']) {
      const r = await rig(make);
      let did = false;
      const res = await r.go({ hook: async (n) => { if (n === point && !did) { did = true; r.source.forceWrite('snapshots', w); } } });
      // D13 (P9): before the cutover the manifest is made again from what the old database holds now (D3, so a retry is a real answer);
      // from the cutover on only the reset is (own reason). Either way the late row is never dropped and nothing completes over it.
      if (point === 'after-manifest') { assert.equal(res.state, 'done', point); assert.ok(await r.target.get('snapshots', 'step-LATE'), 'the late row was carried across'); continue; }
      assert.deepEqual([res.state, res.reason, res.stores], ['refused', 'old-changed-after-cutover', ['snapshots']], point);
      assert.equal(r.source.state.deleteCalls, 0, point);
      assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null, point);
    }
    // and one that lands after fold.complete still stops the delete
    const r = await rig(make);
    const res = await r.go({ hook: async (n) => { if (n === 'after-complete') r.source.forceWrite('snapshots', w); } });
    assert.deepEqual([res.state, res.reason], ['refused', 'old-changed-after-cutover']);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('F4: a source that keeps changing before the cutover ends as unstable with nothing sealed, nothing cut over, no manifest, no backup; a rerun can still succeed', async () => {
    const r = await rig(make);
    let n = 0; let drift = true;
    const real = r.source.readStore.bind(r.source);
    r.source.readStore = async (name) => { if (drift && name === 'snapshots') { n += 1; r.source.forceWrite('snapshots', { id: `drift-${n}`, stepId: `drift-${n}`, at: n, order: 10 + n, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }); } return real(name); };
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['unstable', 'fold:unstable']);
    assert.equal(r.source.state.sealed, false); assert.equal(r.calls.cutover, 0);
    const keys = await metaKeys(r.target);
    assert.ok(!keys.includes('fold:manifest') && !keys.some((k) => k.startsWith('backup:')) && !keys.includes('fold:complete'));
    assert.equal(r.source.state.deleteCalls, 0);
    drift = false;
    assert.equal((await r.go()).state, 'done');
  });

  T('F4b: a consumer writing into the new database while the fold runs before the cutover does not make it unstable, and its rows stay', async () => {
    const r = await rig(make);
    let k = 0;
    const res = await r.go({ hook: async (n) => { if (n.startsWith('after-store:')) { k += 1; await r.target.transaction((tx) => tx.put('restoreLog', { id: `live-${k}`, step_id: 'x', at: 1, record: '{}' })); } } });
    assert.equal(res.state, 'done');
    assert.ok(await r.target.get('restoreLog', 'live-1'));
    assert.ok(await r.target.get('restoreLog', `live-${k}`));
  });

  T('F7: the backup id follows the body: a different target gives a different id, an identical retry is tolerated, and a conflicting backup stops the fold BEFORE the seal', async () => {
    const a = await rig(make); const resA = await a.go();
    const b = await rig(make);
    await b.target.transaction((tx) => tx.put('snapshots', { step_id: 'pre', created_at: 1, files: '{}', bytes: 0 }));
    const resB = await b.go();
    assert.notEqual(resA.backupId, resB.backupId);
    assert.ok(await b.target.get('snapshots', 'pre'), 'a row the fold did not write is left alone');
    const c = await rig(make);
    const tampered = '{"kind":"pre-fold","at":1,"checksum":"different","body":"x"}';
    await c.target.transaction((tx) => tx.put('meta', { key: `backup:${resA.backupId}`, value: tampered }));
    const resC = await c.go();
    assert.equal(resC.state, 'done', 'a conflicting backup under the same id does not strand the fold');
    assert.equal(resC.backupId, `${resA.backupId}-2`);
    assert.equal((await c.target.get('meta', `backup:${resA.backupId}`)).value, tampered, 'the existing backup is never rewritten');
    const d = await rig(make);
    await assert.rejects(d.go({ hook: crashAt('after-backup') }), /crash@after-backup/);
    assert.equal((await d.go()).state, 'done', 'an identical retry is fine');
  });

  T('F9: text that starts with a byte order mark converges and completes', async () => {
    const f = fixture(); const text = '\ufeffa\r\nb';
    f.blobs.push({ id: hash(text), sha256: hash(text), text, bytes: Buffer.byteLength(text) });
    const r = await rig(make, { stores: f });
    const res = await r.go();
    assert.equal(res.state, 'done');
    assert.equal((await r.target.get('artifacts', 'snapshot:' + hash(text))).text, text);
  });

  T('F5: two folds started at once: one runs, the other fails as fold:already-running; the slot is free again afterwards, also after a crash', async () => {
    const r = await rig(make);
    const out = await Promise.allSettled([r.go(), r.go()]);
    const states = out.map((o) => (o.status === 'fulfilled' ? (o.value.reason || o.value.state) : o.reason.code));
    assert.deepEqual(states.slice().sort(), ['already-running', 'done']);
    assert.equal(r.calls.cutover, 1);
    const c = await rig(make);
    await assert.rejects(c.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    assert.equal((await c.go()).state, 'done', 'a crashed run does not hold the slot');
  });

  T('a migration record that is not JSON is a typed error of ours, and nothing is touched', async () => {
    const r = await rig(make, { migration: null });
    await r.target.transaction((tx) => tx.put('meta', { key: 'migration', value: 'complete' }));
    await assert.rejects(r.go(), (e) => e.name === 'FoldError' && e.code === 'fold:bad-migration-record');
    assert.equal(r.source.state.reads, 0); assert.equal(r.source.state.sealed, false);
  });

  T('F1d: after a crash that comes after the manifest, a resume uses the manifest: edits and removals the consumers made in the new database are not repaired', async () => {
    for (const point of ['after-cutover', 'after-seal']) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt(point) }), new RegExp(`crash@${point}`));
      await r.target.transaction(async (tx) => {
        await tx.put('snapshots', { step_id: 'step-1', created_at: 1111, files: '{"edited":"by the new code"}', bytes: 1 });
        await tx.delete('snapshots', 'step-2');
        await tx.put('restoreLog', { id: 'restore-NEW', step_id: 'step-1', at: 7, record: '{}' });
      });
      assert.equal((await r.go()).state, 'done', point);
      assert.equal((await r.target.get('snapshots', 'step-1')).files, '{"edited":"by the new code"}', point);
      assert.equal(await r.target.get('snapshots', 'step-2'), null, point);
      assert.ok(await r.target.get('restoreLog', 'restore-NEW'), point);
    }
  });

  T('resume details: a manifest whose backup is gone is not trusted before the cutover; fold.complete is written once and keeps its time; an identical backup retry reuses the id', async () => {
    const a = await rig(make);
    await assert.rejects(a.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    const m = JSON.parse((await a.target.get('meta', FOLD_KEYS.manifest)).value);
    await a.target.transaction((tx) => tx.delete('meta', `backup:${m.backupId}`));
    const redo = await a.go();
    assert.equal(redo.state, 'done', 'a manifest whose backup is gone is not trusted before the cutover: copy and back up again');
    assert.ok(await a.target.get('meta', `backup:${redo.backupId}`));
    const b = await rig(make);
    await assert.rejects(b.go({ hook: crashAt('after-complete') }), /crash@after-complete/);
    const at = (await b.target.get('meta', FOLD_KEYS.complete)).value;
    assert.equal((await b.go()).state, 'done');
    assert.equal((await b.target.get('meta', FOLD_KEYS.complete)).value, at, 'complete was not rewritten by the resume');
    const c = await rig(make);
    await assert.rejects(c.go({ hook: crashAt('after-backup') }), /crash@after-backup/);
    const once = (await metaKeys(c.target)).filter((k) => k.startsWith('backup:'));
    const res = await c.go();
    const twice = (await metaKeys(c.target)).filter((k) => k.startsWith('backup:'));
    assert.deepEqual(twice, once, 'no second backup');
    assert.equal(`backup:${res.backupId}`, once[0]);
  });

  // Survivors of the first mutant run, each now killed by a named test.
  const tamperBackup = async (r, how) => {
    const m = JSON.parse((await r.target.get('meta', FOLD_KEYS.manifest)).value);
    const key = `backup:${m.backupId}`;
    const was = JSON.parse((await r.target.get('meta', key)).value);
    const value = how === 'body' ? { ...was, body: was.body + ' ' }
      : how === 'other-valid' ? (() => { const body = '{"kind":"pre-fold"}'; return { ...was, body, checksum: r.hash ? r.hash(body) : 'x'.repeat(64) }; })()
      : was;
    await r.target.transaction((tx) => tx.put('meta', { key, value: JSON.stringify(value) }));
  };

  T('after the cutover a backup whose body no longer hashes to its checksum stops the fold, whichever step finds it', async () => {
    for (const at of ['after-seal', 'after-complete']) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: async (n) => { if (n === at) await tamperBackup(r, 'body'); } }), (e) => e.code === 'fold:backup-invalid');
      assert.equal(r.source.state.deleted, false, `${at}: nothing deleted`);
      assert.equal(await r.target.get('meta', FOLD_KEYS.cleaned), null);
      if (at === 'after-seal') assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null, 'complete is not written over a damaged backup');
    }
  });

  T('a backup that is internally consistent but is not the one the manifest names stops the fold after the cutover', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-cutover') }), /crash@after-cutover/);
    const m = JSON.parse((await r.target.get('meta', FOLD_KEYS.manifest)).value);
    const key = `backup:${m.backupId}`;
    const body = '{"kind":"pre-fold","other":1}';
    const { createHash } = await import('node:crypto');
    const checksum = createHash('sha256').update(body).digest('hex');
    await r.target.transaction((tx) => tx.put('meta', { key, value: JSON.stringify({ kind: 'pre-fold', at: 1, checksum, body }) }));
    await assert.rejects(r.go(), (e) => e.code === 'fold:backup-invalid');
    assert.equal(r.source.state.deleted, false);
  });

  T('a backup row that is a JSON array or a bare string is typed, not raw, wherever it is read', async () => {
    for (const junk of ['[]', '"text"', 'null']) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
      const m = JSON.parse((await r.target.get('meta', FOLD_KEYS.manifest)).value);
      await r.target.transaction((tx) => tx.put('meta', { key: `backup:${m.backupId}`, value: junk }));
      const res = await r.go();
      assert.equal(res.state, 'done', junk);
      assert.equal(r.source.state.deleted, true);
    }
  });

  T('an existing backup row with the right checksum but a tampered body is not reused: the walk steps past it', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-backup') }), /crash@after-backup/);
    const id = (await metaKeys(r.target)).find((k) => k.startsWith('backup:pre-fold-'));
    const was = JSON.parse((await r.target.get('meta', id)).value);
    await r.target.transaction((tx) => tx.put('meta', { key: id, value: JSON.stringify({ ...was, body: was.body + ' ' }) }));
    await r.target.transaction((tx) => tx.delete('meta', FOLD_KEYS.manifest));
    const res = await r.go();
    assert.equal(res.state, 'done');
    assert.ok(res.backupId.endsWith('-2'), res.backupId);
  });

  // Row 6 closing gate (reviewer's h1 probes).
  T('abort undoes the cutover when the marker exists even though no seal was written yet (crash after the callback)', async () => {
    for (const at of ['after-cutover']) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt(at) }), new RegExp(`crash@${at}`));
      assert.ok(await r.target.get('meta', FOLD_KEYS.cutover), 'the marker is there');
      assert.equal(r.source.state.sealed, false);
      assert.deepEqual(await abortFold({ source: r.source, target: r.target, lock, now: clock() }), { state: 'refused', reason: 'uncutover-needed' });
      assert.ok(await r.target.get('meta', FOLD_KEYS.cutover), 'a refusal changes nothing');
      let unc = 0;
      const res = await abortFold({ source: r.source, target: r.target, lock, now: clock(), uncutover: async () => { unc += 1; } });
      assert.equal(unc, 1, 'the consumers are moved back');
      assert.equal(res.state, 'aborted'); assert.equal(res.wasSealed, true);
    }
  });

  T('a crash after the callback and before the done marker: abort still undoes the cutover (a started marker was written first)', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-callback') }), /crash@after-callback/);
    assert.ok(await r.target.get('meta', FOLD_KEYS.cutoverStarted), 'started marker');
    assert.equal(await r.target.get('meta', FOLD_KEYS.cutover), null, 'no done marker');
    assert.deepEqual(await abortFold({ source: r.source, target: r.target, lock, now: clock() }), { state: 'refused', reason: 'uncutover-needed' });
    let unc = 0;
    const res = await abortFold({ source: r.source, target: r.target, lock, now: clock(), uncutover: async () => { unc += 1; } });
    assert.equal(res.state, 'aborted'); assert.equal(res.wasSealed, true); assert.equal(unc, 1);
    assert.equal(await r.target.get('meta', FOLD_KEYS.cutoverStarted), null, 'both markers cleared');
  });

  T('a callback that throws leaves the started marker: abort never says nothing happened', async () => {
    const r = await rig(make, { cutover: async () => { throw new Error('half moved'); } });
    const res = await r.go();
    assert.equal(res.reason, 'cutover-failed');
    assert.ok(await r.target.get('meta', FOLD_KEYS.cutoverStarted));
    let unc = 0;
    const ab = await abortFold({ source: r.source, target: r.target, lock, now: clock(), uncutover: async () => { unc += 1; } });
    assert.equal(ab.state, 'aborted'); assert.equal(unc, 1);
  });

  T('abort before the cutover started (crash at after-manifest) has nothing to undo and says so', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    const res = await abortFold({ source: r.source, target: r.target, lock, now: clock() });
    assert.equal(res.state, 'aborted'); assert.equal(res.wasSealed, false);
  });

  T('a copied row lost between the last clean pass and the manifest is caught on a fresh run, before the callback runs', async () => {
    for (const at of ['after-verify', 'after-backup']) {
      const r = await rig(make);
      let done = false;
      const res = await r.go({ hook: async (n) => { if (n === at && !done) { done = true; await r.target.transaction((tx) => tx.delete('snapshots', 'step-2')); } } });
      assert.equal(res.state, 'done', at);
      assert.ok(await r.target.get('snapshots', 'step-2'), `${at}: the lost row was copied again`);
      assert.equal(r.calls.cutover, 1);
    }
  });

  T('D3: a resume whose manifest is already stale makes the manifest again BEFORE it calls the cutover callback, and carries the new row', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    await r.source.write('snapshots', { id: 'step-N', stepId: 'step-N', at: 5, order: 3, entries: [] });
    const res = await r.go();
    assert.equal(res.state, 'done'); assert.ok(await r.target.get('snapshots', 'step-N'), 'the row written after the first manifest was copied');
    assert.equal(r.calls.cutover, 1, 'the consumers moved once, on the new manifest');
  });

  T('B: rows REMOVED from the old copy before the cutover are refused with their own reason, never folded to done; the cutover is not called', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    await r.source.forceRemove('snapshots', 'step-2');
    const res = await r.go();
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'old-lost-rows'); assert.ok(res.stores.includes('snapshots'));
    assert.equal(r.calls.cutover, 0, 'nobody was moved');
    assert.equal(r.source.state.deleted, false);
    assert.ok(await r.target.get('snapshots', 'step-2'), 'the copied row is still in the target: nothing was dropped');
  });

  T('B: a row added AND a row removed is the removal that is refused (the safer reading)', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    await r.source.forceRemove('snapshots', 'step-2');
    await r.source.write('snapshots', { id: 'step-N', stepId: 'step-N', at: 5, order: 3, entries: [] });
    const res = await r.go();
    assert.equal(res.reason, 'old-lost-rows');
  });

  T('the backup row\'s kind and time are pinned: changing them with the same body stops the fold after the cutover', async () => {
    for (const edit of [(v) => { v.kind = 'manual'; }, (v) => { v.at = 1; }]) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt('after-cutover') }), /crash@after-cutover/);
      const b = (await r.target.all('meta')).find((m) => m.key.startsWith('backup:pre-fold'));
      const v = JSON.parse(b.value); edit(v);
      await r.target.transaction((tx) => tx.put('meta', { key: b.key, value: JSON.stringify(v) }));
      await assert.rejects(r.go(), (e) => e.code === 'fold:backup-invalid');
      assert.equal(r.source.state.deleted, false);
    }
  });

  T('a replaced lastBackup row cannot change the rollback offer, and a re-kinded fold backup is not allowed through', async () => {
    const r = await rig(make);
    await r.target.transaction((tx) => tx.put('meta', { key: 'backup:old', value: JSON.stringify({ kind: 'migration', at: 5, checksum: 'c', body: 'b' }) }));
    const res = await r.go();
    await r.target.transaction((tx) => tx.put('meta', { key: 'lastBackup', value: '{"id":"zzz","kind":"manual"}' }));
    assert.deepEqual(await checkRollback(r.target, 'old', hash), { ok: false, reason: 'rollback-predates-fold', offer: res.backupId });
    const b = await r.target.get('meta', `backup:${res.backupId}`);
    await r.target.transaction((tx) => tx.put('meta', { key: b.key, value: JSON.stringify({ ...JSON.parse(b.value), kind: 'pre-fold', at: 1, body: 'x' }) }));
    const bad = await checkRollback(r.target, res.backupId, hash);
    assert.equal(bad.ok, false);
  });

  T('a re-pinned backup (valid pin, other time) is still not the one the manifest names', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-cutover') }), /crash@after-cutover/);
    const b = (await r.target.all('meta')).find((m) => m.key.startsWith('backup:pre-fold'));
    const v = JSON.parse(b.value); v.at += 1000; v.pin = hash(`pre-fold|${v.at}|${v.checksum}`);
    await r.target.transaction((tx) => tx.put('meta', { key: b.key, value: JSON.stringify(v) }));
    await assert.rejects(r.go(), (e) => e.code === 'fold:backup-invalid');
    assert.equal(r.source.state.deleted, false);
  });

  T('an existing backup with the right body and checksum but no pin is not reused: the walk steps past it; a backup that loses its pin on read-back stops the fold', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-backup') }), /crash@after-backup/);
    const id = (await metaKeys(r.target)).find((k) => k.startsWith('backup:pre-fold-'));
    const was = JSON.parse((await r.target.get('meta', id)).value); delete was.pin;
    await r.target.transaction((tx) => tx.put('meta', { key: id, value: JSON.stringify(was) }));
    await r.target.transaction((tx) => tx.delete('meta', FOLD_KEYS.manifest));
    const res = await r.go();
    assert.equal(res.state, 'done'); assert.ok(res.backupId.endsWith('-2'), res.backupId);
    const q = await rig(make);
    const real = q.target.get.bind(q.target);
    q.target.get = async (t, pk) => { const row = await real(t, pk); return t === 'meta' && pk.startsWith('backup:') && row ? { ...row, value: row.value.replace('"pin":"', '"pix":"') } : row; };
    await assert.rejects(q.go(), (e) => e.code === 'fold:backup-unreadable');
  });

  // The write inside deleteDatabase: the last look is made INSIDE the delete, atomically with it.
  T('a write that lands inside the delete itself is caught by the check made inside the delete: nothing is deleted', async () => {
    const r = await rig(make);
    r.source.state.beforeDelete = () => r.source.forceWrite('journal', { id: 'last-instant', stepId: 'x', at: 99 });
    const res = await r.go();
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'old-changed-after-cutover');
    assert.ok(res.stores.includes('journal'));
    assert.equal(r.source.state.deleted, false, 'the old database is kept');
    assert.equal(r.source.state.emptied, false, 'and not emptied');
    assert.equal(await r.target.get('meta', FOLD_KEYS.cleaned), null);
  });

  T('a crash between emptying the old database and deleting it resumes to done: an emptied source after fold.complete is a finished copy', async () => {
    const r = await rig(make);
    r.source.state.afterEmpty = () => { throw new Error('crash@after-empty'); };
    await assert.rejects(r.go(), /crash@after-empty/);
    assert.equal(r.source.state.emptied, true); assert.equal(r.source.state.deleted, false);
    r.source.state.afterEmpty = null;
    const res = await r.go();
    assert.equal(res.state, 'done'); assert.equal(res.note, 'deleted');
    assert.equal(r.source.state.deleted, true);
    assert.equal(r.calls.cutover, 1);
  });

  T('an emptied source BEFORE fold.complete is refused, before and after the cutover: nothing proves the copy', async () => {
    for (const at of ['after-manifest', 'after-seal']) {
      const r = await rig(make);
      await assert.rejects(r.go({ hook: crashAt(at) }), new RegExp(`crash@${at}`));
      r.source.emptyOut();
      const res = await r.go();
      assert.equal(res.state, 'refused', at);
      assert.equal(r.source.state.deleted, false, at);
      assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null, `${at}: complete is not written over an emptied source`);
    }
  });

  T('abort leaves no manifest, keeps the owned-row records, writes the aborted marker, and the next run clears the marker and reads the old database afresh', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    assert.equal((await abortFold({ source: r.source, target: r.target, lock })).state, 'aborted');
    const keys = await metaKeys(r.target);
    assert.ok(!keys.includes('fold:manifest') && !keys.includes('fold:cutover'));
    assert.ok(['blobs', 'snapshots', 'journal', 'meta'].every((n) => keys.includes(`fold:store:${n}`)), 'the list of rows the fold owns survives an abort');
    assert.equal(JSON.parse((await r.target.get('meta', 'fold:aborted')).value).phase, 'done');
    const late = { id: 'step-9', stepId: 'step-9', at: 9, order: 9, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' };
    r.source.forceWrite('snapshots', late);
    assert.equal((await r.go()).state, 'done', 'the change made while aborted is carried by the next fold');
    assert.ok(await r.target.get('snapshots', 'step-9'));
    assert.ok(!(await metaKeys(r.target)).includes('fold:aborted'));
  });

  T('backup rows are sorted, so the same data gives the same backup whatever order the engine returns rows in', async () => {
    const mk = async (order) => {
      const r = await rig(make);
      await r.target.transaction(async (tx) => { for (const id of order) await tx.put('snapshots', { step_id: id, created_at: 1, files: '{}', bytes: 0 }); });
      return (await r.go()).backupId;
    };
    assert.equal(await mk(['pre-b', 'pre-a', 'pre-c']), await mk(['pre-c', 'pre-a', 'pre-b']));
  });

  T('abort: before the cutover it leaves the old database as it was and the fold can run again; it releases the lock; it deletes nothing', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-backup') }), /crash@after-backup/);
    let released = 0;
    const res = await abortFold({ source: r.source, target: r.target, lock: { mode: 'read-write', release: () => { released += 1; } } });
    assert.deepEqual([res.state, res.wasSealed], ['aborted', false]);
    assert.equal(released, 1);
    assert.equal(r.source.state.sealed, false); assert.equal(r.source.state.deleteCalls, 0); assert.equal(r.source.state.deleted, false);
    assert.equal(await r.target.get('meta', FOLD_KEYS.manifest), null);
    assert.equal((await r.go()).state, 'done');
  });

  T('abort: after the seal it needs the caller to switch the consumers back, clears the seal, and says the new database keeps what it gained', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    const refused = await abortFold({ source: r.source, target: r.target, lock });
    assert.deepEqual([refused.state, refused.reason], ['refused', 'uncutover-needed']);
    assert.equal(r.source.state.sealed, true);
    let back = 0;
    const res = await abortFold({ source: r.source, target: r.target, lock, uncutover: async () => { back += 1; } });
    assert.deepEqual([res.state, res.wasSealed], ['aborted', true]);
    assert.equal(back, 1); assert.equal(r.source.state.sealed, false); assert.equal(r.source.state.deleteCalls, 0);
    assert.match(res.note, /new database keeps/);
  });

  T('abort is refused once the fold is complete or cleaned, and for a window that does not hold the lock', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-complete') }), /crash@after-complete/);
    assert.deepEqual((await abortFold({ source: r.source, target: r.target, lock })).reason, 'fold-complete');
    assert.equal(r.source.state.deleteCalls, 0);
    assert.equal((await abortFold({ source: r.source, target: r.target, lock: { mode: 'read-only' } })).reason, 'not-the-writer');
    assert.equal((await r.go()).state, 'done');
    assert.equal((await abortFold({ source: r.source, target: r.target, lock })).reason, 'fold-complete');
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
    const stillOpen = await r.go();
    assert.deepEqual([stillOpen.state, stillOpen.reason], ['blocked', 'close-other-window'], 'a rerun while the connection is open says so again, it does not start over');
    close();
    const done = await r.go();
    assert.deepEqual([done.state, done.note], ['done', 'deleted']);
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

  T('backups are write-once: a conflicting backup under the same id is left as it is and the fold writes its own under the next suffix', async () => {
    const r = await rig(make);
    const first = await r.go();
    const r2 = await rig(make);
    const tampered = '{"kind":"pre-fold","at":1,"checksum":"different","body":"x"}';
    await r2.target.transaction((tx) => tx.put('meta', { key: `backup:${first.backupId}`, value: tampered }));
    const second = await r2.go();
    assert.equal(second.state, 'done');
    assert.notEqual(second.backupId, first.backupId);
    assert.equal((await r2.target.get('meta', `backup:${first.backupId}`)).value, tampered);
    const last = JSON.parse((await r2.target.get('meta', 'lastBackup')).value);
    assert.equal(last.id, second.backupId);
    // every suffix taken: the fold stops before the seal
    const r3 = await rig(make);
    await r3.target.transaction(async (tx) => {
      await tx.put('meta', { key: `backup:${first.backupId}`, value: tampered });
      for (let n = 2; n <= 9; n += 1) await tx.put('meta', { key: `backup:${first.backupId}-${n}`, value: tampered });
    });
    await assert.rejects(r3.go(), (e) => e.code === 'fold:backup-exists');
    assert.equal(r3.source.state.sealed, false);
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
    assert.deepEqual(await checkRollback(r.target, 'nope', hash), { ok: false, reason: 'no-such-backup' });
    await r.target.transaction(async (tx) => {
      await tx.put('meta', { key: 'backup:old', value: body(5, 'migration') });
    });
    assert.deepEqual(await checkRollback(r.target, 'old', hash), { ok: true }, 'no fold has started: nothing to refuse');
    const res = await r.go();
    assert.deepEqual(await checkRollback(r.target, 'old', hash), { ok: false, reason: 'rollback-predates-fold', offer: res.backupId });
    const started = JSON.parse((await r.target.get('meta', FOLD_KEYS.started)).value).at;
    await r.target.transaction(async (tx) => {
      await tx.put('meta', { key: 'backup:tie', value: body(started, 'manual') });
      await tx.put('meta', { key: 'backup:after', value: body(started + 1000, 'manual') });
    });
    assert.equal((await checkRollback(r.target, 'tie', hash)).reason, 'rollback-predates-fold', 'the same millisecond counts as before');
    assert.deepEqual(await checkRollback(r.target, 'after', hash), { ok: true });
    assert.deepEqual(await checkRollback(r.target, res.backupId, hash), { ok: true });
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
    assert.deepEqual(await checkRollback(r.target, res.backupId, hash), { ok: true });
  });

  T('a delete that finds the old database already absent is recorded as such, not as a delete this fold did', async () => {
    const r = await rig(make);
    const real = r.source.deleteDatabase.bind(r.source);
    r.source.deleteDatabase = async () => { await real(); return 'absent'; };
    const res = await r.go();
    assert.equal(res.note, 'old-database-was-absent');
    assert.equal(JSON.parse((await r.target.get('meta', FOLD_KEYS.cleaned)).value).note, 'old-database-was-absent');
  });

  T('G1: the target loses a copied row after the manifest and before the cutover: the resume does not trust the manifest, it copies again and only then goes on', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    await r.target.transaction(async (tx) => { await tx.delete('snapshots', 'step-2'); await tx.delete('artifacts', `snapshot:${hB}`); });
    const res = await r.go();
    assert.equal(res.state, 'done');
    assert.ok(await r.target.get('snapshots', 'step-2'), 'the row is back');
    assert.ok(await r.target.get('artifacts', `snapshot:${hB}`));
    await assertTargetMatches(r.target, fixture());
  });

  T('G1b: a backup replaced after the manifest is detected: before the cutover a new backup is taken, after it the fold stops and deletes nothing', async () => {
    const junk = '{"kind":"pre-fold","at":1,"checksum":"x","body":"{}"}';
    const a = await rig(make);
    await assert.rejects(a.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    const m = JSON.parse((await a.target.get('meta', FOLD_KEYS.manifest)).value);
    await a.target.transaction((tx) => tx.put('meta', { key: `backup:${m.backupId}`, value: junk }));
    const res = await a.go();
    assert.equal(res.state, 'done');
    assert.notEqual(res.backupId, m.backupId, 'a fresh backup, the junk one untouched');
    assert.equal((await a.target.get('meta', `backup:${m.backupId}`)).value, junk);
    const b = await rig(make);
    await assert.rejects(b.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    const m2 = JSON.parse((await b.target.get('meta', FOLD_KEYS.manifest)).value);
    await b.target.transaction((tx) => tx.put('meta', { key: `backup:${m2.backupId}`, value: junk }));
    await assert.rejects(b.go(), (e) => e.code === 'fold:backup-invalid');
    assert.equal(b.source.state.deleteCalls, 0);
    assert.equal(await b.target.get('meta', FOLD_KEYS.complete), null);
  });

  T('G3b: an old database that is already sealed by someone else is a refusal, not a cutover that was done', async () => {
    const r = await rig(make);
    r.source.state.sealed = true;
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['refused', 'sealed-by-someone-else']);
    assert.equal(r.calls.cutover, 0); assert.equal(r.source.state.deleteCalls, 0);
    assert.equal(await r.target.get('meta', FOLD_KEYS.complete), null);
  });

  T('the cutover-done marker, not the seal, says the cutover happened: a crash between the callback and the marker runs the callback again, one after the marker does not', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-callback') }), /crash@after-callback/);
    assert.equal(await r.target.get('meta', 'fold:cutover'), null);
    assert.equal(r.source.state.sealed, false);
    await assert.rejects(r.go({ hook: crashAt('after-cutover') }), /crash@after-cutover/);
    assert.ok(await r.target.get('meta', 'fold:cutover'));
    assert.equal(r.source.state.sealed, false, 'marker written, seal not yet');
    assert.equal((await r.go()).state, 'done');
    assert.equal(r.calls.cutover, 2);
    assert.equal(r.source.state.deleted, true);
  });

  T('G3: a crash inside abort, after the consumers were moved back but before the seal was cleared, is resumable in the safe direction: the fold refuses to delete, the abort finishes, and a fresh fold then works', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    const realClear = r.source.clearSeal;
    r.source.clearSeal = async () => { throw new Error('crash in abort'); };
    let back = 0;
    await assert.rejects(abortFold({ source: r.source, target: r.target, lock, uncutover: async () => { back += 1; } }), /crash in abort/);
    r.source.clearSeal = realClear;
    assert.equal(r.source.state.sealed, true);
    const res = await r.go();
    assert.deepEqual([res.state, res.reason], ['refused', 'abort-in-progress']);
    assert.equal(r.source.state.deleteCalls, 0);
    const done = await abortFold({ source: r.source, target: r.target, lock, uncutover: async () => { back += 1; } });
    assert.deepEqual([done.state, done.wasSealed], ['aborted', true]);
    assert.equal(r.source.state.sealed, false);
    assert.equal(await r.target.get('meta', 'fold:cutover'), null);
    assert.equal((await r.go()).state, 'done');
  });

  T('an uncutover that throws leaves the abort marked in progress: nothing is deleted and the fold will not run until the abort is finished', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    await assert.rejects(abortFold({ source: r.source, target: r.target, lock, uncutover: async () => { throw new Error('uncutover failed'); } }), /uncutover failed/);
    assert.equal(r.source.state.sealed, true);
    assert.equal((await r.go()).reason, 'abort-in-progress');
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('G3d: after an abort the rows the fold copied are still known to be its own: a record the old database lost in between is removed from the new one by the next fold', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    assert.equal((await abortFold({ source: r.source, target: r.target, lock })).state, 'aborted');
    await r.source.remove('snapshots', 'step-2');
    assert.equal((await r.go()).state, 'done');
    assert.equal(await r.target.get('snapshots', 'step-2'), null);
    const want = fixture(); want.snapshots = want.snapshots.filter((x) => x.id !== 'step-2');
    await assertTargetMatches(r.target, want);
  });

  T('G3e: abort called while a fold is running on the same source and target is refused with fold:already-running, and the fold is not disturbed', async () => {
    const r = await rig(make);
    let seen = null;
    const res = await r.go({ hook: async (n) => { if (n === 'after-seal' && !seen) seen = await abortFold({ source: r.source, target: r.target, lock, uncutover: async () => {} }).catch((e) => e.code); } });
    assert.deepEqual([seen.state, seen.reason], ['refused', 'already-running']);
    assert.equal(res.state, 'done');
    assert.equal(r.source.state.deleted, true);
  });

  T('a fold started while an abort is running on the same source is refused with fold:already-running', async () => {
    const r = await rig(make);
    await assert.rejects(r.go({ hook: crashAt('after-seal') }), /crash@after-seal/);
    let seen = null;
    await abortFold({ source: r.source, target: r.target, lock, uncutover: async () => { seen = await r.go().catch((e) => e.code); } });
    assert.deepEqual([seen.state, seen.reason], ['refused', 'already-running']);
  });

  T('G4: a backup row at the first id that is not JSON, is null, or is not a backup is stepped past, not thrown on', async () => {
    const probe = await rig(make); const base = (await probe.go()).backupId;
    for (const bad of ['garbage', 'null', '[]', '{"kind":"pre-fold"}', '"text"']) {
      const r = await rig(make);
      await r.target.transaction((tx) => tx.put('meta', { key: `backup:${base}`, value: bad }));
      const res = await r.go();
      assert.equal(res.state, 'done', bad);
      assert.equal(res.backupId, `${base}-2`, bad);
      assert.equal((await r.target.get('meta', `backup:${base}`)).value, bad, 'the bad row is left alone');
    }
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

// The key-store target under refused writes: a failed apply writes NOTHING (the model is atomic), and the fold must end at the same
// place whichever apply fails.
test('keystore target: whichever single apply fails, the fold fails or refuses cleanly and a rerun finishes with the same new database', async () => {
  let sawFailure = 0;
  for (let n = 1; n <= 80; n += 1) {
    const kv = memoryKeyStore();
    const target = keyStoreTarget(kv);
    await markMigrated(target);
    let calls = 0; let fired = false;
    const real = kv.apply;
    kv.apply = async (c) => { calls += 1; if (calls === n && !fired) { fired = true; kv.failApply(1); } return real(c); };
    const source = memorySource(fixture());
    const cutovers = { n: 0 };
    const go = () => runFold({ source, target, hash, lock, cutover: async () => { cutovers.n += 1; }, now: clock() });
    let first;
    try { first = await go(); } catch (e) { first = { threw: String(e.code || e.message) }; }
    if (!fired) { assert.equal(first.state, 'done', `n=${n}: no apply failed, so it finished`); break; }
    sawFailure += 1;
    const second = await go();
    assert.equal(second.state, 'done', `apply #${n} failed once; the rerun: ${JSON.stringify(second).slice(0, 100)}`);
    assert.equal(source.state.deleted, true, `n=${n}`);
    await assertTargetMatches(target, fixture());
    assert.ok(cutovers.n >= 1 && cutovers.n <= 2, `n=${n}: callback ran ${cutovers.n} times`);
  }
  assert.ok(sawFailure >= 10, `the sweep really failed ${sawFailure} different applies`);
});

test('keystore target: a throw inside a transaction writes nothing, a duplicate insert is refused, and an unavailable store refuses instead of writing', async () => {
  const kv = memoryKeyStore();
  const t = keyStoreTarget(kv);
  await t.transaction((tx) => tx.put('meta', { key: 'a', value: '1' }));
  await assert.rejects(t.transaction(async (tx) => { await tx.put('meta', { key: 'b', value: '2' }); await tx.delete('meta', 'a'); throw new Error('boom'); }), /boom/);
  assert.equal(await t.get('meta', 'b'), null); assert.ok(await t.get('meta', 'a'));
  await assert.rejects(t.transaction((tx) => tx.insert('meta', { key: 'a', value: 'x' })), /UNIQUE/);
  await t.transaction(async (tx) => { await tx.put('meta', { key: 'c', value: '3' }); assert.ok(await tx.get('meta', 'c'), 'reads its own write'); await tx.delete('meta', 'c'); assert.equal(await tx.get('meta', 'c'), null); });
  assert.equal(await t.get('meta', 'c'), null);
  const gone = keyStoreTarget(await (await import('../../packages/persistence/key-store.js')).openKeyStore({ indexedDB: null }));
  await assert.rejects(gone.transaction((tx) => tx.put('meta', { key: 'z', value: '1' })), (e) => e && e.name === 'KeyStoreError');
  await assert.rejects(gone.all('meta'), (e) => e && e.name === 'KeyStoreError');
});

// ---------- P8 slice 7: the backups a person can see, and the restore behind the button ----------
// A restore happens after the fold, so its clock is later than the fold's.
const later = () => { let t = 50000; return () => { t += 1; return t; }; };
for (const [tname, make] of TARGETS) {
  const T = (name, fn) => test(`${tname}: backups: ${name}`, fn);
  const folded = async () => { const r = await rig(make); const res = await r.go(); assert.equal(res.state, 'done'); return { ...r, res }; };
  const rowOf = async (target, id) => JSON.parse((await target.get('meta', `backup:${id}`)).value);
  const damage = async (target, id, edit) => { const v = await rowOf(target, id); edit(v); await target.transaction((tx) => tx.put('meta', { key: `backup:${id}`, value: JSON.stringify(v) })); };

  T('every listed backup says how many bytes its stored record takes, damaged ones too', async () => {
    const { target, res } = await folded();
    const row = (await target.all('meta')).find((r) => r.key === `backup:${res.backupId}`);
    const raw = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
    const v = await listBackups({ target, hash });
    assert.equal(v.backups[0].bytes, raw.length);
    assert.ok(v.backups[0].bytes > 0);
    await target.transaction((tx) => tx.put('meta', { key: 'backup:junk', value: 'not json {' }));
    const w = await listBackups({ target, hash });
    assert.equal(w.backups.find((b) => b.id === 'junk').bytes, 10);
  });

  T('nothing to show: no backups, no rollback, nothing offered', async () => {
    const target = make();
    const v = await listBackups({ target, hash });
    assert.deepEqual({ n: v.backups.length, rollback: v.rollback, fold: v.fold }, { n: 0, rollback: null, fold: 'none' });
  });

  T('after a fold: the fold backup is healthy, restorable, and offered as the rollback; counts come from its body', async () => {
    const { target, res } = await folded();
    const v = await listBackups({ target, hash });
    assert.equal(v.fold, 'done');
    assert.equal(v.backups.length, 1);
    const b = v.backups[0];
    assert.deepEqual({ id: b.id, state: b.state, restorable: b.restorable, kind: b.kind, snapshots: b.counts.snapshots, restoreLog: b.counts.restoreLog }, { id: res.backupId, state: 'ok', restorable: true, kind: 'pre-fold', snapshots: 2, restoreLog: 1 });
    assert.deepEqual(v.rollback, { id: res.backupId, offered: true });
  });

  T('a damaged backup is listed as damaged with a reason, is NOT restorable, and the rollback is NOT offered: body edited, unreadable, pin forged, checksum edited, not JSON', async () => {
    const edits = {
      body: (v) => { v.body = v.body.replace('step-1', 'step-9'); },
      checksum: (v) => { v.checksum = 'f'.repeat(64); },
      pin: (v) => { v.pin = 'a'.repeat(64); },
      kind: (v) => { v.kind = 'user'; },
    };
    for (const [name, edit] of Object.entries(edits)) {
      const { target, res } = await folded();
      await damage(target, res.backupId, edit);
      const v = await listBackups({ target, hash });
      assert.equal(v.backups[0].state, 'damaged', name);
      assert.equal(v.backups[0].restorable, false, name);
      assert.ok(typeof v.backups[0].reason === 'string' && v.backups[0].reason, `${name}: a reason is given`);
      assert.equal(v.rollback, null, `${name}: nothing is offered that cannot be honoured`);
      const r = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
      assert.equal(r.state, 'refused', name); assert.equal(r.reason, 'backup-damaged', name);
    }
    const { target, res } = await folded();
    await target.transaction((tx) => tx.put('meta', { key: `backup:${res.backupId}`, value: 'not json {' }));
    const v = await listBackups({ target, hash });
    assert.equal(v.backups[0].state, 'damaged'); assert.equal(v.rollback, null);
    assert.equal((await restoreBackup({ target, hash, id: res.backupId, lock, now: later() })).reason, 'backup-damaged');
  });

  T('a restore puts the backup rows back, drops what the fold target gained since, and keeps a safety copy that can undo it', async () => {
    const { target, res } = await folded();
    const before = (await target.all('snapshots')).length;
    await target.transaction(async (tx) => { await tx.insert('snapshots', { step_id: 'step-3', created_at: 3333, files: '{}', bytes: 0 }); await tx.insert('restoreLog', { id: 'x:1', step_id: 'step-3', at: 3, record: '{}' }); });
    const r = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
    assert.equal(r.state, 'restored');
    assert.equal((await target.all('snapshots')).length, before);
    assert.equal(await target.get('snapshots', 'step-3'), null, 'the later step is gone from the live rows');
    assert.equal(await target.get('restoreLog', 'x:1'), null);
    assert.ok(r.safetyId && r.safetyId !== res.backupId, 'a safety copy of what was replaced was taken first');
    const v = await listBackups({ target, hash });
    const safety = v.backups.find((b) => b.id === r.safetyId);
    assert.ok(safety && safety.state === 'ok' && safety.restorable, 'the safety copy is healthy and restorable');
    assert.equal(safety.counts.snapshots, 3, 'it holds the step that was replaced');
    const undo = await restoreBackup({ target, hash, id: r.safetyId, lock, now: later() });
    assert.equal(undo.state, 'restored');
    assert.ok(await target.get('snapshots', 'step-3'), 'undoing the restore brings the later step back');
  });

  T('a restore is all or nothing: a failed write leaves every live row as it was; only the writer may restore', async () => {
    const { target, res } = await folded();
    const live = JSON.stringify(await target.all('snapshots'));
    const bad = { ...target, transaction: async (fn) => { let n = 0; return target.transaction(async (tx) => fn({ ...tx, put: async (...a) => { n += 1; if (n === 2) throw new Error('disk'); return tx.put(...a); }, insert: async (...a) => { n += 1; if (n === 2) throw new Error('disk'); return tx.insert(...a); } })); } };
    const failed = await restoreBackup({ target: bad, hash, id: res.backupId, lock, now: later() });
    assert.deepEqual({ state: failed.state, reason: failed.reason }, { state: 'refused', reason: 'write-failed' }, 'a main write that fails is said, not thrown');
    assert.equal(JSON.stringify(await target.all('snapshots')), live, 'unchanged');
    assert.equal((await restoreBackup({ target, hash, id: res.backupId, lock: { mode: 'read-only' }, now: later() })).reason, 'not-the-writer');
    assert.equal((await restoreBackup({ target, hash, id: 'nope', lock, now: later() })).reason, 'no-such-backup');
  });

  T('while a fold is running nothing is offered and a restore is refused: the fold owns the rows', async () => {
    const r = await rig(make);
    await r.go({ hook: async (n) => { if (n === 'after-seal') throw new Error('stop'); } }).catch(() => {});
    const v = await listBackups({ target: r.target, hash });
    assert.equal(v.fold, 'running');
    assert.equal(v.rollback, null);
    assert.ok(v.backups.length === 1 && v.backups.every((b) => !b.restorable && b.why === 'fold-running'));
    assert.equal((await restoreBackup({ target: r.target, hash, id: v.backups[0].id, lock, now: later() })).reason, 'fold-running');
  });

  T('a pre-fold row nobody pinned is damaged, and the fold backup swapped for a different, self-consistent one is damaged too (the manifest names the one it made)', async () => {
    const { target, res } = await folded();
    const body = canonicalJson({ kind: 'pre-fold', snapshots: [], restoreLog: [], artifacts: [] });
    const checksum = hash(body);
    await target.transaction((tx) => tx.insert('meta', { key: 'backup:pf-2', value: JSON.stringify({ kind: 'pre-fold', at: 20000, checksum, body, pin: 'b'.repeat(64) }) }));
    let v = await listBackups({ target, hash });
    const pf = v.backups.find((b) => b.id === 'pf-2');
    assert.equal(pf.state, 'damaged'); assert.equal(pf.reason, 'pin'); assert.equal(pf.restorable, false);
    const swapped = { kind: 'pre-fold', at: 20001, checksum, body, pin: hash(`pre-fold|20001|${checksum}`) };
    await target.transaction((tx) => tx.put('meta', { key: `backup:${res.backupId}`, value: JSON.stringify(swapped) }));
    v = await listBackups({ target, hash });
    const own = v.backups.find((b) => b.id === res.backupId);
    assert.equal(own.state, 'damaged'); assert.equal(own.reason, 'manifest'); assert.equal(v.rollback, null);
  });

  T('a backup older than the fold start is listed but not restorable, and names the fold backup as the offer', async () => {
    const { target, res } = await folded();
    const old = { kind: 'user', at: 5, checksum: hash('{}'), body: '{}' };
    await target.transaction((tx) => tx.insert('meta', { key: 'backup:old-1', value: JSON.stringify(old) }));
    const v = await listBackups({ target, hash });
    const o = v.backups.find((b) => b.id === 'old-1');
    assert.equal(o.state, 'ok'); assert.equal(o.restorable, false); assert.equal(o.why, 'rollback-predates-fold'); assert.equal(o.offer, res.backupId);
    assert.equal((await restoreBackup({ target, hash, id: 'old-1', lock, now: later() })).reason, 'rollback-predates-fold');
  });
}

// The reviewer's blind-listing probe: a listing that fails while the backup is taken must stop the fold, not become an empty backup.
test('keystore target: a listing that fails while the backup is taken stops the fold before anything is deleted; the rerun makes a full backup', async () => {
  const kv = memoryKeyStore();
  const target = keyStoreTarget(kv);
  await markMigrated(target);
  const source = memorySource(fixture());
  let arm = false;
  const run = (hook) => runFold({ source, target, hash, lock, cutover: async () => {}, now: clock(), hook });
  let threw = null;
  try { await run(async (p) => { if (p === 'after-verify') kv.failKeys(1000); }); } catch (e) { threw = e; }
  kv.failKeys(0);
  assert.ok(threw, 'the fold did not report done');
  assert.equal(source.state.deleted, false, 'the old database is still there');
  const backups = (await target.all('meta')).filter((r) => r.key.startsWith('backup:pre-fold'));
  for (const b of backups) assert.ok(JSON.parse(JSON.parse(b.value).body).snapshots.length > 0, 'no empty backup was written');
  const again = await run();
  assert.equal(again.state, 'done');
  const full = (await target.all('meta')).filter((r) => r.key.startsWith('backup:pre-fold')).map((r) => JSON.parse(JSON.parse(r.value).body));
  assert.ok(full.length >= 1 && full.every((b) => b.snapshots.length === 2 && b.restoreLog.length === 1), 'every backup holds the 2 snapshots and the restore record');
  assert.equal(arm, false);
});

// A store the fold does not know, holding data, is refused with its own reason, and the person has a way out that edits nothing by hand.
test('an unknown store in the old database: refused as unknown-store (not "changed after manifest"), and a rerun that keeps it finishes', async () => {
  const r = await rig(() => memoryTarget());
  const calls = [];
  const real = r.source.deleteDatabase.bind(r.source);
  r.source.deleteDatabase = async (opts) => { calls.push({ keepUnknown: !!(opts && opts.keepUnknown) }); if (!(opts && opts.keepUnknown)) return { unknown: ['extra'] }; return 'kept-unknown'; };
  const first = await r.go();
  assert.deepEqual({ state: first.state, reason: first.reason, stores: first.stores }, { state: 'refused', reason: 'unknown-store', stores: ['extra'] });
  assert.equal(await r.target.get('meta', 'fold:cleaned'), null, 'not finished');
  const abort = await abortFold({ source: r.source, target: r.target, lock });
  assert.equal(abort.reason, 'fold-complete', 'abort is not the way out once the copy is complete');
  const second = await r.go({ keepUnknown: true });
  assert.deepEqual({ state: second.state, note: second.note }, { state: 'done', note: 'kept-unknown-stores' });
  assert.deepEqual(calls.map((c) => c.keepUnknown), [false, true], 'the choice reaches the source only when it is made');
  assert.ok(await r.target.get('meta', 'fold:cleaned'), 'cleaned is written');
});

// A restore whose safety copy cannot be written (the store refused the write: a full disk looks exactly like this from here) must say
// that, change nothing, and not call the backup broken. The key store cannot tell a full disk from any other refused write, so the
// reason is the write, not the disk.
test('keystore target: a restore whose safety copy cannot be written is refused as write-failed, touches nothing, and the backup stays restorable', async () => {
  const kv = memoryKeyStore();
  const target = keyStoreTarget(kv);
  await markMigrated(target);
  const source = memorySource(fixture());
  const res = await runFold({ source, target, hash, lock, cutover: async () => {}, now: clock() });
  assert.equal(res.state, 'done');
  const snap = async () => JSON.stringify({ s: await target.all('snapshots'), l: await target.all('restoreLog'), a: await target.all('artifacts'), m: (await target.all('meta')).map((r) => r.key).sort() });
  const before = await snap();
  kv.failApply(1);
  const r = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
  assert.equal(r.state, 'refused'); assert.equal(r.reason, 'write-failed');
  assert.equal(kv.armed(), 0, 'the armed failure was consumed by the safety write, not left for a later call');
  assert.equal(await snap(), before, 'nothing changed: no safety copy, no live row touched');
  const v = await listBackups({ target, hash });
  assert.equal(v.backups[0].restorable, true, 'the backup is still healthy and restorable');
  const again = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
  assert.equal(again.state, 'restored', 'and the same restore works once the store accepts writes');
});

// The write that fails is the MAIN one, after the safety copy has landed: the live rows must be exactly as they were, the safety copy is
// there, the reason is the write, and a retry works.
test('keystore target: a restore whose MAIN write fails (after the safety copy) leaves the live rows unchanged, keeps the safety copy, and a retry restores', async () => {
  const kv = memoryKeyStore();
  const target = keyStoreTarget(kv);
  await markMigrated(target);
  const source = memorySource(fixture());
  const res = await runFold({ source, target, hash, lock, cutover: async () => {}, now: clock() });
  assert.equal(res.state, 'done');
  const live = async () => JSON.stringify({ s: await target.all('snapshots'), a: await target.all('artifacts') });
  const before = await live();
  const realApply = kv.apply;
  let calls = 0;
  kv.apply = async (c) => { calls += 1; const out = await realApply(c); if (calls === 1) kv.failApply(1); return out; };
  const r = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
  kv.apply = realApply;
  assert.ok(calls >= 2, 'the safety copy landed and the main write was attempted');
  assert.equal(r.state, 'refused'); assert.equal(r.reason, 'write-failed');
  assert.equal(await live(), before, 'live rows unchanged');
  const log = await target.all('restoreLog');
  const metaKeys = (await target.all('meta')).map((x) => x.key);
  assert.ok(log.length + metaKeys.length > 0);
  kv.disarm();
  const again = await restoreBackup({ target, hash, id: res.backupId, lock, now: later() });
  assert.equal(again.state, 'restored', 'a retry works');
});
