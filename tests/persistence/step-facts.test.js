// tests/persistence/step-facts.test.js
// P9: readStepFacts feeds decideStepStore from the real fold rows, the real key-store rows and the old store, on memory, sqlite and keystore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../packages/persistence/migrate.js';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { runFold, abortFold, resetFold, readStepFacts, acknowledgeOldSteps, FOLD_KEYS, STEPS_MARKER_KEY } from '../../packages/persistence/snapshot-fold.js';
import { decideStepStore } from '../../packages/persistence/step-store-states.js';
import { keyStoreStepAdapter } from '../../packages/snapshots/kv-adapter.js';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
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
const later = () => { let t = 50000; return () => ++t; };

for (const [tname, make] of TARGETS) {
  const T = (name, fn) => test(`${tname}: ${name}`, fn);
  // The step adapter writes the KEY STORE; the sql target is only a fold target (its artifacts rows do not take the adapter's blob rows:
  // 'Provided value cannot be bound to SQLite parameter 5'). Tests that write a step through the adapter skip it and say so.
  const TS = (name, fn) => test(`${tname}: ${name}`, { skip: tname === 'sqlite' ? 'the step adapter targets the key store, not the sql fold target' : false }, fn);
  async function rig() {
    const target = make();
    await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
    const source = memorySource(fixture());
    const fold = (extra = {}) => runFold({ source, target, hash, lock, cutover: async () => {}, now: clock(), keepOld: true, ...extra });
    const facts = (extra = {}) => readStepFacts({ source, target, hash, keyStore: 'ok', ...extra });
    const decide = async (extra = {}) => decideStepStore(await facts(extra));
    return { target, source, fold, facts, decide };
  }
  const step = async (r, id = 'post-1', files = { 'z.js': 'zed' }, now = () => 20000) => createSnapshotStore({ db: keyStoreStepAdapter({ target: r.target, hash, canWrite: () => true, now }), sha256: hash }).capture({ stepId: id, files });

  T('real flows reach their states: nothing 1, interrupted 4, cutover recorded 5, sealed 6, complete 7, removal pending 8, abort 17, rolled back 10, reset open 15, running here 2', async () => {
    let r = await rig(); assert.equal((await r.decide()).state, 1);
    r = await rig(); await assert.rejects(r.fold({ hook: crashAt('after-manifest') }), /crash/); assert.equal((await r.decide()).state, 4);
    r = await rig(); await assert.rejects(r.fold({ hook: crashAt('after-cutover') }), /crash/); assert.equal((await r.decide()).state, 5);
    r = await rig(); await assert.rejects(r.fold({ hook: crashAt('after-seal') }), /crash/); assert.equal((await r.decide()).state, 6);
    r = await rig(); await r.fold(); const d7 = await r.decide(); assert.deepEqual([d7.state, d7.store], [7, 'new']);
    r = await rig(); await assert.rejects(r.fold({ keepOld: false, hook: crashAt('before-delete') }), /crash/); assert.equal((await r.decide()).state, 8);
    r = await rig(); await assert.rejects(r.fold({ hook: crashAt('after-cutover') }), /crash/);
    await abortFold({ source: r.source, target: r.target, lock, uncutover: async () => {} }); assert.equal((await r.decide()).state, 17);
    r = await rig(); await r.fold(); await resetFold({ source: r.source, target: r.target, hash, lock, now: later(), mode: 'rollback', clearHint: async () => {} }); assert.equal((await r.decide()).state, 10);
    r = await rig(); await r.fold(); await assert.rejects(resetFold({ source: r.source, target: r.target, hash, lock, now: later(), mode: 'fresh', clearHint: async () => {}, refold: (p) => r.fold(p), hook: crashAt('after-reset-aborted') }), /crash/); assert.equal((await r.decide()).state, 15);
    r = await rig(); let during = null; await r.fold({ hook: async (n) => { if (n === 'after-manifest' && !during) during = (await r.decide()).state; } }); assert.equal(during, 2);
  });
  T('unavailable key store reads nothing and decides 11 (the hint changes only the sentence); another window holding the lock mid-fold decides 3', async () => {
    const r = await rig();
    const a = decideStepStore(await readStepFacts({ source: r.source, target: null, hash, keyStore: 'unavailable' }));
    const b = decideStepStore(await readStepFacts({ source: r.source, target: null, hash, keyStore: 'unavailable', hint: true }));
    assert.deepEqual([a.state, a.store, b.state, b.store], [11, 'none', 11, 'none']); assert.notEqual(a.sentence, b.sentence);
    await assert.rejects(r.fold({ hook: crashAt('after-manifest') }), /crash/);
    assert.equal((await r.decide({ lockElsewhere: true })).state, 3);
  });
  TS('integrity before any step: a missing fold row is 12, a changed one 13; after a step: a missing blob is 12, an unparsable row 13, a counter below a row 14', async () => {
    let r = await rig(); await r.fold(); await r.target.transaction((tx) => tx.delete('artifacts', 'snapshot:' + hA)); assert.equal((await r.decide()).state, 12);
    r = await rig(); await r.fold(); const row = await r.target.get('snapshots', 'step-1'); await r.target.transaction((tx) => tx.put('snapshots', { ...row, bytes: 9999 })); assert.equal((await r.decide()).state, 13);
    r = await rig(); await r.fold(); await step(r); assert.equal((await r.decide()).state, 7, 'a legitimate step, with the usage row replaced, is not damage');
    const blob = (await r.target.all('artifacts')).find((a) => a.key !== 'snapshot:' + hA && a.key.startsWith('snapshot:'));
    await r.target.transaction((tx) => tx.delete('artifacts', blob.key)); assert.equal((await r.decide()).state, 12);
    r = await rig(); await r.fold(); await step(r); const s = await r.target.get('snapshots', 'post-1'); await r.target.transaction((tx) => tx.put('snapshots', { ...s, files: '{not json' })); assert.equal((await r.decide()).state, 13);
    r = await rig(); await r.fold(); await step(r); const u = await r.target.get('meta', 'snapshot:usage'); await r.target.transaction((tx) => tx.put('meta', { ...u, value: JSON.stringify({ bytes: 1, order: 0 }) })); assert.equal((await r.decide()).state, 14);
  });
  TS('takeover: the old copy changed after the move with no step written since is 16; with a step in the key store and a new step in the old copy it is 19 with the count, and acknowledging it makes it 7 until the old copy changes again', async () => {
    let r = await rig(); await r.fold(); r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
    const d16 = await r.decide(); assert.deepEqual([d16.state, d16.store], [16, 'none']);
    r = await rig(); await r.fold(); await step(r); r.source.forceWrite('snapshots', { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' });
    const d19 = await r.decide(); assert.deepEqual([d19.state, d19.store, d19.n], [19, 'new', 1]);
    assert.deepEqual(await acknowledgeOldSteps({ source: r.source, target: r.target, hash }), { acknowledged: 1 });
    assert.equal((await r.decide()).state, 7);
    r.source.forceWrite('snapshots', { id: 'later', stepId: 'later', at: 10, order: 3, entries: [], kind: 'step', status: 'complete' });
    const again = await r.decide(); assert.deepEqual([again.state, again.n], [19, 2]);
  });
  T('D3, by behaviour: for every crash point, with and without a change to the old copy since, the action the state offers is one the engine carries out', async () => {
    const late = { id: 'late', stepId: 'late', at: 9, order: 2, entries: [], kind: 'step', status: 'complete' };
    const seen = new Set();
    for (const point of ['after-verify', 'after-backup', 'after-manifest', 'after-callback', 'after-cutover', 'after-seal']) {
      for (const change of [false, true]) {
        const r = await rig();
        await assert.rejects(r.fold({ hook: crashAt(point) }), /crash/);
        if (change) r.source.forceWrite('snapshots', late);
        const d = await r.decide(); seen.add(`${point}/${change}:${d.state}:${d.action}`);
        if (d.action === 'continue' || d.action === 'resume') {
          const res = await r.fold();
          assert.equal(res.state, 'done', `${point} change=${change}: state ${d.state} offers ${d.action}, the engine said ${res.reason}`);
        } else if (d.action === 'reset') {
          const res = await resetFold({ source: r.source, target: r.target, hash, lock, now: later(), mode: 'rollback', clearHint: async () => {} });
          assert.notEqual(res.state, 'refused', `${point} change=${change}: state ${d.state} offers reset, the engine said ${res.reason}`);
        } else assert.fail(`${point} change=${change}: state ${d.state} offers nothing to do for a stopped fold`);
      }
    }
    assert.ok([...seen].some((x) => x.endsWith(':16:reset')), 'a change after the cutover reaches the start-over state');
  });
  TS('the marker changing while a window is open is 18', async () => {
    const r = await rig(); await r.fold();
    const at = (await r.target.get('meta', STEPS_MARKER_KEY)) ? 'x' : null;
    assert.equal((await r.decide({ markerAtOpen: at })).state, 7);
    await step(r); assert.equal((await r.decide({ markerAtOpen: at })).state, 18);
  });
  TS('reading facts writes nothing', async () => {
    const r = await rig(); await r.fold(); await step(r);
    const snap = async () => JSON.stringify([await r.target.all('meta'), await r.target.all('snapshots'), await r.target.all('artifacts')]);
    const before = await snap(); await r.facts(); await r.facts({ lockElsewhere: true });
    assert.equal(await snap(), before);
  });
}
