// tests/persistence/fold-reset.test.js
// P9: the one resumable reset (rollback and fresh fold are the same operation, mode differs). Memory, sqlite and keystore targets.
// Kill points: after each of the seven steps. A reset is resumed by calling it again; until it finishes no fold may run (reset-in-progress).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../packages/persistence/migrate.js';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { runFold, resetFold, listBackups, restoreBackup, FOLD_KEYS, STEPS_MARKER_KEY } from '../../packages/persistence/snapshot-fold.js';
import { shellT } from '../../packages/tool-runtime/shell.js';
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
const KILL_POINTS = ['after-reset-row', 'after-reset-aborted', 'after-reset-complete-deleted', 'after-reset-unsealed', 'after-reset-rows', 'after-reset-hint', 'after-reset-refold'];
const crashAt = (name) => { let fired = false; return (n) => { if (n === name && !fired) { fired = true; throw new Error(`crash@${name}`); } }; };
const has = async (target, key) => !!(await target.get('meta', key));

async function rig(make) {
  const target = make();
  await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(fixture());
  const calls = { cutover: 0, hint: 0 };
  const cutover = async () => { calls.cutover += 1; };
  const fold = (extra = {}) => runFold({ source, target, hash, lock, cutover, now: clock(), keepOld: true, ...extra });
  const reset = (mode, extra = {}) => resetFold({ source, target, hash, lock, now: clock(), mode, clearHint: async () => { calls.hint += 1; }, refold: (pass) => fold(pass), ...extra });
  return { target, source, calls, fold, reset };
}
// `markerAt` null writes the older marker with no time (refuses every backup); a number is the moment the first post-move step was saved.
const addPostSwitchStep = (target, markerAt = null, blob = null) => target.transaction(async (tx) => {
  const files = blob ? JSON.stringify({ entries: [{ path: 'a.js', sha256: blob, blobKey: 'snapshot:' + blob, bytes: 13, status: 'captured' }] }) : '{"entries":[]}';
  await tx.put('snapshots', { step_id: 'post-1', created_at: 5, files, bytes: 0 });
  await tx.put('meta', { key: STEPS_MARKER_KEY, value: JSON.stringify(markerAt == null ? { step: 'post-1' } : { stepId: 'post-1', at: markerAt }) });
});
const later = () => { let t = 50000; return () => { t += 1; return t; }; };

for (const [tname, make] of TARGETS) {
  const T = (name, fn) => test(`${tname}: ${name}`, fn);

  T('rollback: complete gone, seal off, cutover rows gone, the keep row stays, the reset row is gone, rows kept, hint cleared once', async () => {
    const r = await rig(make);
    await r.fold();
    const res = await r.reset('rollback');
    assert.equal(res.state, 'reset'); assert.equal(res.mode, 'rollback');
    assert.equal(await has(r.target, FOLD_KEYS.complete), false);
    assert.equal(await has(r.target, FOLD_KEYS.cutover), false);
    assert.equal(await has(r.target, FOLD_KEYS.cutoverStarted), false);
    assert.equal(await has(r.target, FOLD_KEYS.manifest), false);
    assert.equal(await has(r.target, FOLD_KEYS.keep), true, 'the keep intent survives the reset');
    assert.equal(await has(r.target, FOLD_KEYS.reset), false);
    assert.equal(await has(r.target, FOLD_KEYS.aborted), true);
    assert.equal(await r.source.isSealed(), false);
    assert.equal((await r.target.all('snapshots')).length, 1, 'rollback keeps the copied rows');
    assert.equal(r.calls.hint, 1);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  T('fresh: a new fold runs through the reset, the old store is sealed again and never deleted, the result is the same as an uncrashed fold', async () => {
    const r = await rig(make);
    await r.fold();
    const res = await r.reset('fresh');
    assert.equal(res.state, 'reset'); assert.equal(res.mode, 'fresh');
    assert.equal(await has(r.target, FOLD_KEYS.complete), true);
    assert.equal(await r.source.isSealed(), true);
    assert.equal(await has(r.target, FOLD_KEYS.reset), false);
    assert.equal((await r.target.all('snapshots')).length, 1);
    assert.equal(r.source.state.deleteCalls, 0);
  });

  for (const point of KILL_POINTS) {
    T(`kill at ${point}: reopen, no fold may run, resuming the reset finishes it`, async () => {
      const r = await rig(make);
      await r.fold();
      await assert.rejects(r.reset('fresh', { hook: crashAt(point) }), new RegExp(`crash@${point}`));
      assert.equal(await has(r.target, FOLD_KEYS.reset), true, 'the reset row is the durable fact that it was interrupted');
      const blocked = await r.fold();
      assert.equal(blocked.state, 'refused'); assert.equal(blocked.reason, 'reset-in-progress');
      const done = await r.reset('rollback');
      assert.equal(done.state, 'reset'); assert.equal(done.mode, 'fresh', 'the recorded mode wins over the mode asked on resume');
      assert.equal(await has(r.target, FOLD_KEYS.reset), false);
      assert.equal(await has(r.target, FOLD_KEYS.complete), true);
      assert.equal(await r.source.isSealed(), true);
      assert.equal(r.source.state.deleteCalls, 0, 'nothing in the interrupted reset deleted the old store');
    });
  }

  T('the reviewer case: crash after the complete row is deleted, then a fold called WITHOUT keepOld still does not delete', async () => {
    const r = await rig(make);
    await r.fold();
    await assert.rejects(r.reset('fresh', { hook: crashAt('after-reset-complete-deleted') }), /crash@/);
    // The reset's own pass, but the caller forgot the option:
    const res = await r.reset('fresh', { refold: (pass) => runFold({ source: r.source, target: r.target, hash, lock, cutover: async () => {}, now: clock(), ...pass }) });
    assert.equal(res.state, 'reset');
    assert.equal(r.source.state.deleteCalls, 0);
    assert.equal(r.source.state.deleted, false);
  });

  T('fresh with a post-switch step: a NEW backup holding it is taken and listed BEFORE anything is deleted; the step row (not a fold row) stays live with its marker, so R7 still refuses a restore', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target);
    const before = (await listBackups({ target: r.target, hash })).backups.map((b) => b.id);
    let listedBeforeDelete = null;
    const res = await r.reset('fresh', { hook: async (n) => {
      if (n === 'after-reset-row') {
        const row = JSON.parse((await r.target.get('meta', FOLD_KEYS.reset)).value);
        const view = await listBackups({ target: r.target, hash });
        const b = view.backups.find((x) => x.id === row.backupId);
        listedBeforeDelete = b ? { state: b.state, snaps: b.counts.snapshots, had: before.includes(row.backupId) } : null;
        assert.equal(await has(r.target, FOLD_KEYS.complete), true, 'nothing deleted yet');
      }
    } });
    assert.equal(res.state, 'reset');
    assert.deepEqual(listedBeforeDelete, { state: 'ok', snaps: 2, had: false });
    assert.ok(await r.target.get('snapshots', 'post-1'), 'the reset does not delete a row the fold did not write');
    assert.equal(await has(r.target, STEPS_MARKER_KEY), true, 'the marker stays: the step it describes is still live');
    const view = await listBackups({ target: r.target, hash });
    const nb = view.backups.find((b) => b.id === res.backupId);
    assert.ok(nb && nb.state === 'ok' && nb.counts.snapshots === 2, JSON.stringify(nb));
    assert.equal(nb.restorable, false); assert.equal(nb.why, 'steps-written-since-move');
  });

  T('fresh refuses, changing nothing, when the new backup cannot be taken', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target);
    // The store refuses every backup write from here on.
    const orig = r.target.transaction.bind(r.target);
    r.target.transaction = async (fn) => { return orig(async (tx) => { const wrapped = { ...tx, insert: async (t, row) => { if (t === 'meta' && String(row.key).startsWith('backup:')) { throw new Error('storage refused'); } return tx.insert(t, row); } }; return fn(wrapped); }); };
    const res = await r.reset('fresh');
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'reset-backup-failed');
    assert.equal(await has(r.target, FOLD_KEYS.reset), false, 'no reset row: nothing started');
    assert.equal(await has(r.target, FOLD_KEYS.complete), true);
    assert.equal(await r.source.isSealed(), true);
    assert.ok(await r.target.get('snapshots', 'post-1'));
    assert.equal(await has(r.target, STEPS_MARKER_KEY), true);
  });

  T('fresh deletes only the rows the fold wrote: rows that predate the fold survive', async () => {
    const r = await rig(make);
    await r.target.transaction(async (tx) => {
      await tx.put('snapshots', { step_id: 'older-1', created_at: 1, files: '{"entries":[]}', bytes: 0 });
    });
    await r.fold();
    assert.ok(await r.target.get('snapshots', 'older-1'));
    await r.reset('fresh');
    assert.ok(await r.target.get('snapshots', 'older-1'), 'a row the fold did not write is never cleared');
    assert.ok(await r.target.get('snapshots', 'step-1'), 'the fold wrote it again from the old store');
  });

  T('fresh removes a copied row whose source row is gone (kills the mutant where the per-store records delete nothing)', async () => {
    const r = await rig(make);
    await r.fold();
    r.source.forceRemove('snapshots', 'step-1');
    assert.ok(await r.target.get('snapshots', 'step-1'));
    const res = await r.reset('fresh');
    assert.equal(res.state, 'reset');
    assert.equal(await r.target.get('snapshots', 'step-1'), null, 'the stale copy is deleted by the fold\'s own record of what it wrote');
  });

  T('rollback is refused once a post-switch step exists, and changes nothing', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target);
    const res = await r.reset('rollback');
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'steps-written-since-move');
    assert.equal(await has(r.target, FOLD_KEYS.reset), false);
    assert.equal(await has(r.target, FOLD_KEYS.complete), true);
    assert.equal(await r.source.isSealed(), true);
  });

  T('R7: while a post-switch step exists no backup is restorable, and restoreBackup refuses with the same reason', async () => {
    const r = await rig(make);
    await r.fold();
    const id = (await listBackups({ target: r.target, hash })).backups[0].id;
    assert.equal((await listBackups({ target: r.target, hash })).backups[0].restorable, true);
    await addPostSwitchStep(r.target);
    const view = await listBackups({ target: r.target, hash });
    assert.equal(view.backups[0].restorable, false);
    assert.equal(view.backups[0].why, 'steps-written-since-move');
    const res = await restoreBackup({ target: r.target, hash, id, lock, now: clock() });
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'steps-written-since-move');
  });

  T('DEAD-END WALK: after a fresh reset that leaves a post-switch step, no available action restores anything or clears the marker (this test states the limit; it is not a bug fix)', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target);
    const first = await r.reset('fresh');
    assert.equal(first.state, 'reset');
    const walk = async () => {
      const view = await listBackups({ target: r.target, hash });
      assert.ok(view.backups.length >= 2, 'there are backups to try');
      for (const b of view.backups) {
        assert.equal(b.restorable, false, `${b.id} is not restorable`);
        const res = await restoreBackup({ target: r.target, hash, id: b.id, lock, now: clock() });
        assert.deepEqual([res.state, res.reason], ['refused', 'steps-written-since-move'], b.id);
      }
      const rb = await r.reset('rollback');
      assert.deepEqual([rb.state, rb.reason], ['refused', 'steps-written-since-move']);
      assert.equal(await has(r.target, STEPS_MARKER_KEY), true);
    };
    await walk();
    // The only action that is allowed is another fresh reset. It succeeds, changes nothing that matters, and leaves the same limit.
    const again = await r.reset('fresh');
    assert.equal(again.state, 'reset');
    await walk();
    assert.ok(await r.target.get('snapshots', 'post-1'), 'his post-switch step is never removed by any of this');
  });

  T('R7 by time (A): a backup taken before the marker is refused; the reset\'s backup, taken after it, restores; restoring keeps the marker and the step', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target, 20000, hA);
    const res = await r.reset('fresh', { now: later() });
    assert.equal(res.state, 'reset');
    const view = await listBackups({ target: r.target, hash });
    const before = view.backups.filter((b) => b.at <= 20000); const after = view.backups.filter((b) => b.at > 20000);
    assert.ok(before.length >= 1 && after.length >= 1, 'one backup on each side of the marker');
    for (const b of before) { assert.equal(b.restorable, false); const x = await restoreBackup({ target: r.target, hash, id: b.id, lock, now: later() }); assert.deepEqual([x.state, x.reason], ['refused', 'steps-written-since-move']); }
    for (const b of after) assert.equal(b.restorable, true, `${b.id} holds the post-switch step and is offered`);
    const pick = after[0];
    const ok = await restoreBackup({ target: r.target, hash, id: pick.id, lock, now: later() });
    assert.equal(ok.state, 'restored', JSON.stringify(ok));
    assert.equal(await has(r.target, STEPS_MARKER_KEY), true, 'restoring keeps the marker');
    assert.ok(await r.target.get('snapshots', 'post-1'), 'and his step');
  });
  T('R7 by time: a backup taken in the SAME millisecond as the marker is refused (the safe side)', async () => {
    const r = await rig(make);
    await r.fold();
    const view0 = await listBackups({ target: r.target, hash });
    await addPostSwitchStep(r.target, view0.backups[0].at);
    const view = await listBackups({ target: r.target, hash });
    assert.equal(view.backups[0].restorable, false);
  });
  T('B: fresh reset never deletes a blob a live post-switch step still uses; a refused refold leaves his rows intact', async () => {
    const r = await rig(make);
    await r.fold();
    await addPostSwitchStep(r.target, 20000, hA);
    const blobs = async () => (await r.target.all('artifacts')).filter((a) => a.key === 'snapshot:' + hA).length;
    assert.equal(await blobs(), 1);
    const refused = await r.reset('fresh', { now: later(), refold: async () => ({ state: 'refused', reason: 'open-connection' }) });
    assert.equal(refused.reason, 'open-connection');
    assert.equal(await blobs(), 1, 'the blob is still there after a refused refold');
    assert.ok(await r.target.get('snapshots', 'post-1'));
    const done = await r.reset('fresh', { now: later() });
    assert.equal(done.state, 'reset');
    assert.equal(await blobs(), 1, 'and after the refold finishes');
    assert.ok(await r.target.get('snapshots', 'post-1'));
  });

  T('D: a fold-written row changed after the fold is in a backup before a fresh reset deletes anything; an unchanged store reuses the same backup', async () => {
    const r = await rig(make);
    await r.fold();
    const row = await r.target.get('snapshots', 'step-1');
    await r.target.transaction((tx) => tx.put('snapshots', { ...row, bytes: 999999 }));
    const res = await r.reset('fresh', { now: later() });
    assert.equal(res.state, 'reset');
    const b = (await listBackups({ target: r.target, hash })).backups.find((x) => x.id === res.backupId);
    assert.ok(b && b.state === 'ok' && b.counts.snapshots >= 1);
    const raw = JSON.parse((await r.target.get('meta', 'backup:' + res.backupId)).value).body;
    assert.match(raw, /999999/, 'the changed row is in the backup the reset relies on');
  });

  T('C: the reset pass is one-shot and dies with the reset; a second reset during the refold is refused by the hold the reset keeps', async () => {
    const r = await rig(make);
    await r.fold();
    let saved = null; let inner = null;
    const res = await r.reset('fresh', { refold: async (pass) => {
      saved = pass;
      inner = await r.reset('fresh');
      return r.fold(pass);
    } });
    assert.equal(res.state, 'reset');
    assert.deepEqual([inner.state, inner.reason], ['refused', 'already-running'], 'the hold stays across the refold, and the second press is a returned reason');
    // a saved copy opens nothing later, even with a reset row written by hand
    await r.target.transaction((tx) => tx.put('meta', { key: FOLD_KEYS.reset, value: JSON.stringify({ mode: 'fresh', at: 1, backupId: null }) }));
    const late = await r.fold(saved);
    assert.deepEqual([late.state, late.reason], ['refused', 'reset-in-progress']);
  });
  T('C: the pass works once: a second runFold with the same live pass is refused', async () => {
    const r = await rig(make);
    await r.fold();
    let second = null;
    await r.reset('fresh', { refold: async (pass) => { const a = await r.fold(pass); second = await r.fold(pass); return a; } });
    assert.match(String(second.reason), /already-running/, JSON.stringify(second));
  });

  T('1: a marker whose at is -5, 0, in seconds, or before the oldest backup the fold took is unreadable and refuses every backup; a valid at behaves as before', async () => {
    const r = await rig(make);
    await r.fold();
    const oldest = Math.min(...(await listBackups({ target: r.target, hash })).backups.map((b) => b.at));
    for (const at of [-5, 0, Math.floor(oldest / 1000), oldest - 1, null, 'x']) {
      await r.target.transaction((tx) => tx.put('meta', { key: STEPS_MARKER_KEY, value: JSON.stringify({ stepId: 'p', at }) }));
      const res = await r.reset('fresh', { now: later() });
      const view = await listBackups({ target: r.target, hash });
      assert.equal(view.backups.every((b) => !b.restorable), true, `at ${at}`);
      assert.ok(res.state);
    }
  });
  T('2: takeBackup stamps its time BEFORE it reads the body', async () => {
    const r = await rig(make);
    await r.fold();
    const seen = []; let t = 70000;
    await r.reset('fresh', { now: () => { seen.push('now'); return ++t; } });
    assert.ok(seen.length >= 1);
    const src = (await import('node:fs')).readFileSync(new URL('../../packages/persistence/snapshot-fold.js', import.meta.url), 'utf8');
    assert.ok(src.indexOf('const stamped = now()') < src.indexOf('const body = await currentBody(target)'), 'convention check only');
  });
  T('3: a double press is a returned reason with a sentence, never a throw', async () => {
    const r = await rig(make);
    await r.fold();
    let inner; let innerFold;
    await r.reset('fresh', { refold: async (pass) => { innerFold = await runFold({ source: r.source, target: r.target, hash, lock, cutover: async () => {} }); inner = await r.reset('rollback'); return r.fold(pass); } });
    assert.deepEqual([innerFold.state, innerFold.reason], ['refused', 'already-running']);
    assert.deepEqual([inner.state, inner.reason], ['refused', 'already-running']);
    for (const lang of ['ar', 'en']) assert.ok(shellT(lang, 'shell.fold.reason.already-running').length > 20);
  });
  T('5: the start-again sentence says removed steps can come back, ar and en', () => {
    assert.match(shellT('en', 'shell.fold.reason.old-changed-after-cutover'), /removed since the move can come back/);
    assert.match(shellT('ar', 'shell.fold.reason.old-changed-after-cutover'), /قد تعود خطوات/);
  });

  T('6: a fresh reset keeps the newest three backups and the fold\'s own, even when the own one is the oldest; the rest are removed', async () => {
    const r = await rig(make);
    await r.fold();
    const own = (await listBackups({ target: r.target, hash })).own;
    for (let i = 0; i < 6; i += 1) {
      const row = await r.target.get('snapshots', 'step-1');
      await r.target.transaction((tx) => tx.put('snapshots', { ...row, bytes: 1000 + i }));
      const res = await r.reset('fresh', { now: (() => { let t = 100000 + i * 1000; return () => ++t; })() });
      assert.equal(res.state, 'reset');
    }
    const ids = (await listBackups({ target: r.target, hash })).backups.map((b) => b.id);
    assert.ok(ids.includes(own), 'the fold\'s own backup is never evicted');
    assert.ok(ids.length <= 4, `newest three plus the fold's own: ${ids.length}`);
  });

  T('the restore refusal sentences admit the limit: they do not say "now" or promise a later path', () => {
    for (const lang of ['ar', 'en']) {
      for (const key of ['shell.backup.blocked.steps-written-since-move', 'shell.fold.reason.steps-written-since-move']) {
        const v = shellT(lang, key);
        assert.equal(lang === 'ar' ? /الآن/.test(v) : /\bnow\b/i.test(v), false, `${lang} ${key}: ${v}`);
        assert.equal(lang === 'ar' ? /حتى يتوفر دمج الخطوات/.test(v) : /until steps can be merged/.test(v), true, `${lang} ${key} must say it lasts until the merge exists: ${v}`);
      }
    }
  });

  T('after the old store is deleted (cleaned) a reset is refused: there is nothing to go back to', async () => {
    const r = await rig(make);
    await r.fold({ keepOld: false });
    const res = await r.reset('fresh');
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'old-gone');
  });

  T('D13: the old store changed after the cutover and the seal: the run says so with its own reason, and the reset is the way out', async () => {
    const r = await rig(make);
    await assert.rejects(r.fold({ hook: crashAt('after-seal') }), /crash@after-seal/);
    r.source.forceWrite('journal', { id: 'late:1', stepId: 'late', at: 9 });
    const res = await r.fold();
    assert.equal(res.state, 'refused'); assert.equal(res.reason, 'old-changed-after-cutover');
    const again = await r.fold();
    assert.equal(again.reason, 'old-changed-after-cutover', 'every later run refuses the same way');
    const out = await r.reset('fresh');
    assert.equal(out.state, 'reset');
    assert.equal(await has(r.target, FOLD_KEYS.complete), true);
  });

  T('D3: with cutoverStarted recorded (the callback may have run) a changed old store is still refused, never rebuilt', async () => {
    const r = await rig(make);
    await assert.rejects(r.fold({ hook: crashAt('after-callback') }), /crash@after-callback/);
    await r.target.transaction((tx) => tx.delete('meta', FOLD_KEYS.cutover));
    r.source.forceWrite('journal', { id: 'late:9', stepId: 'late', at: 9 });
    const res = await r.fold();
    assert.deepEqual([res.state, res.reason], ['refused', 'old-database-changed-after-manifest']);
  });
  T('D3 bound: an old store that changes on EVERY manifest never lets the rebuild spin: it stops at the cap as unstable, nothing moved, nothing completed', async () => {
    const r = await rig(make); let n = 0;
    const res = await r.fold({ hook: async (name) => { if (name === 'after-manifest') { n += 1; r.source.forceWrite('journal', { id: `late:${n}`, stepId: 'late', at: 9 + n }); } } });
    assert.equal(res.state, 'unstable'); assert.equal(res.reason, 'fold:unstable');
    assert.ok(n >= 2 && n <= 5, `rebuilt ${n} times, within the cap of 5`);
    assert.equal(r.calls.cutover, 0); assert.equal(await has(r.target, FOLD_KEYS.complete), false);
    // and once the old store stops changing, the next try finishes
    assert.equal((await r.fold()).state, 'done');
  });
  T('C: repeated unstable attempts do not pile up backups: the count stays within the bound', async () => {
    const r = await rig(make); let n = 0;
    const count = async () => (await r.target.all('meta')).filter((m) => m.key.startsWith('backup:')).length;
    let worst = 0;
    for (let k = 0; k < 4; k += 1) {
      const res = await r.fold({ hook: async (name) => { if (name === 'after-manifest') { n += 1; r.source.forceWrite('snapshots', { id: `s-late-${n}`, stepId: `s-late-${n}`, at: 100 + n, order: 50 + n, entries: [] }); } } });
      assert.equal(res.state, 'unstable'); worst = Math.max(worst, await count());
    }
    assert.ok(worst <= 4, `backups after four unstable attempts: ${worst}`);
  });
  T('4: a fresh reset whose refold ends unstable keeps the backup the reset itself took', async () => {
    const r = await rig(make); assert.equal((await r.fold()).state, 'done');
    let n = 0;
    const out = await resetFold({ source: r.source, target: r.target, hash, lock: { mode: 'read-write' }, now: (() => { let t = 90000; return () => ++t; })(), mode: 'fresh', clearHint: async () => {},
      refold: (p) => r.fold({ ...p, hook: async (name) => { if (name === 'after-manifest') { n += 1; r.source.forceWrite('snapshots', { id: `late-${n}`, stepId: `late-${n}`, at: 100 + n, order: 50 + n, entries: [] }); } } }) }).catch((e) => ({ threw: e }));
    const row = await r.target.get('meta', FOLD_KEYS.reset);
    const id = row ? JSON.parse(row.value).backupId : null;
    assert.ok(id, `the reset row names its backup (${JSON.stringify(out).slice(0, 120)})`);
    assert.ok(await r.target.get('meta', `backup:${id}`), `the reset's own backup ${id} survived the unstable end`);
  });
  T('D3: a fold before the cutover that finds the old store changed is retried to the end (the retry the sentence offers works), every time', async () => {
    const r = await rig(make);
    await assert.rejects(r.fold({ hook: crashAt('after-manifest') }), /crash@after-manifest/);
    r.source.forceWrite('journal', { id: 'late:2', stepId: 'late', at: 9 });
    const res = await r.fold();
    assert.equal(res.state, 'done'); assert.equal((await r.fold()).state, 'done', 'and again');
  });
}
