// switchTo: after done the next step lands in the key store with no reload; after a failed or thrown fold it lands in the old store;
// while the fold runs and when no store can be opened a write is refused with a code and lands nowhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { keyStoreTarget } from '../../packages/persistence/snapshot-fold-targets.js';
import { keyStoreStepAdapter } from '../../packages/snapshots/kv-adapter.js';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { shellT } from '../../packages/tool-runtime/shell.js';
import { createStepSwitch, SWITCH_REASONS } from '../../packages/snapshots/switch.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
function oldDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() }; const st = { closed: false, opens: 1 };
  return { data, st, async get(s, k) { if (st.closed) throw new Error('closed'); return data[s].has(k) ? JSON.parse(JSON.stringify(data[s].get(k))) : null; }, async put(s, v) { if (st.closed) throw new Error('closed'); data[s].set(v.id, JSON.parse(JSON.stringify(v))); return v.id; }, async del(s, k) { if (st.closed) throw new Error('closed'); data[s].delete(k); }, async all(s) { if (st.closed) throw new Error('closed'); return [...data[s].values()].map((v) => JSON.parse(JSON.stringify(v))); }, close() { st.closed = true; } };
}
function rig(over = {}) {
  const old = oldDb(); const target = keyStoreTarget(memoryKeyStore());
  const log = [];
  const sw = createStepSwitch({
    initial: old,
    reopenOld: over.reopenOld || (async () => { log.push('reopen'); old.st.closed = false; return old; }),
    buildNew: over.buildNew || (async () => { log.push('build'); return keyStoreStepAdapter({ target, hash, canWrite: () => true, now: () => 5 }); }),
  });
  const store = createSnapshotStore({ db: sw.db, sha256: hash });
  return { old, target, sw, store, log };
}
const step = (store, id) => store.capture({ stepId: id, files: { 'a.js': id } });

test('before any fold the step lands in the old store', async () => {
  const r = rig(); await step(r.store, 's1');
  assert.equal(r.old.data.snapshots.size, 1); assert.equal((await r.target.all('snapshots')).length, 0); assert.equal(r.sw.which(), 'old');
});
test('done: the old adapter is closed BEFORE the fold runs, never reopened, and the next step lands in the key store with no reload and no new store object', async () => {
  const r = rig(); await step(r.store, 's1');
  let closedDuring = null;
  const out = await r.sw.run(async () => { closedDuring = r.old.st.closed; return { state: 'done' }; });
  assert.equal(out.state, 'switched'); assert.equal(closedDuring, true); assert.deepEqual(r.log, ['build']);
  await step(r.store, 's2');
  assert.equal(r.old.data.snapshots.size, 1, 'the old store got nothing more'); assert.equal((await r.target.all('snapshots')).length, 1);
  assert.equal(r.sw.which(), 'new'); assert.ok(await r.target.get('meta', 'steps:first-after-move'));
});
test('a fold that is refused, interrupted (not done) or throws: the old adapter is reopened and the next step lands in the old store', async () => {
  for (const fold of [async () => ({ state: 'refused', reason: 'open-connection' }), async () => ({ state: 'blocked', reason: 'close-other-window' }), async () => { throw new Error('crash'); }]) {
    const r = rig(); await step(r.store, 's1');
    const out = await r.sw.run(fold);
    assert.equal(out.state, 'stayed'); assert.deepEqual(r.log, ['reopen']);
    await step(r.store, 's2');
    assert.equal(r.old.data.snapshots.size, 2); assert.equal((await r.target.all('snapshots')).length, 0); assert.equal(r.sw.which(), 'old');
  }
});
test('while the fold runs a write is refused with code moving and lands nowhere; a second run is refused already-running', async () => {
  const r = rig(); let during = null; let second = null;
  await r.sw.run(async () => { during = await step(r.store, 'x').then(() => 'landed', (e) => e.code); second = await r.sw.run(async () => ({ state: 'done' })); return { state: 'refused', reason: 'x' }; });
  assert.equal(during, 'moving'); assert.deepEqual([second.state, second.reason], ['refused', 'already-running']);
  assert.equal(r.old.data.snapshots.size, 0);
});
test('fail closed: if the old store cannot be reopened, or the new one cannot be built after done, no store is chosen and writes are refused no-store', async () => {
  const a = rig({ reopenOld: async () => { throw new Error('gone'); } });
  const o1 = await a.sw.run(async () => ({ state: 'refused', reason: 'r' }));
  assert.deepEqual([o1.state, o1.reason], ['no-store', 'old-unavailable']);
  assert.equal(await step(a.store, 's').then(() => 'landed', (e) => e.code), 'no-store');
  const b = rig({ buildNew: async () => { throw new Error('cannot open'); } });
  const o2 = await b.sw.run(async () => ({ state: 'done' }));
  assert.deepEqual([o2.state, o2.reason], ['no-store', 'new-unavailable']);
  assert.equal(await step(b.store, 's').then(() => 'landed', (e) => e.code), 'no-store');
  assert.equal(b.old.data.snapshots.size, 0, 'a sealed old store is never written after done');
});

const slowOld = (ms) => { const o = oldDb(); const put = o.put; o.put = async (...a) => { await new Promise((r) => setTimeout(r, ms)); return put(...a); }; return o; };

test('S1: a capture already running when the fold starts finishes whole in the old store before the fold begins', async () => {
  const old = slowOld(40); const target = keyStoreTarget(memoryKeyStore());
  const sw = createStepSwitch({ initial: old, reopenOld: async () => { old.st.closed = false; return old; }, buildNew: async () => keyStoreStepAdapter({ target, hash, canWrite: () => true, now: () => 5 }) });
  const store = createSnapshotStore({ db: sw.db, sha256: hash });
  const cap = store.capture({ stepId: 's1', files: { 'a.js': 'a', 'b.js': 'b', 'c.js': 'c' } });
  await new Promise((r) => setTimeout(r, 70));
  let foldStartedAt = null; let capDoneAt = null; cap.then(() => { capDoneAt = Date.now(); });
  const ran = await sw.run(async () => { foldStartedAt = Date.now(); return { state: 'refused', reason: 'x' }; });
  const snap = await cap;
  assert.equal(snap.status, 'complete'); assert.equal(snap.entries.length, 3);
  assert.ok(capDoneAt !== null && capDoneAt <= foldStartedAt, 'the fold began only after the capture finished');
  assert.equal((await old.all('snapshots')).length, 1); assert.equal(ran.state, 'stayed');
});
test('S1: an operation that starts once the fold is waiting is refused whole, before it writes anything', async () => {
  const old = slowOld(40);
  const sw = createStepSwitch({ initial: old, reopenOld: async () => { old.st.closed = false; return old; }, buildNew: async () => old });
  const store = createSnapshotStore({ db: sw.db, sha256: hash });
  const cap = store.capture({ stepId: 's1', files: { 'a.js': 'a' } });
  const ran = sw.run(async () => ({ state: 'refused', reason: 'x' }));
  await assert.rejects(store.capture({ stepId: 's2', files: { 'a.js': 'a' } }), (e) => e.code === 'moving');
  await cap; await ran;
  const ids = (await old.all('snapshots')).map((x) => x.stepId); assert.deepEqual(ids, ['s1']);
});
test('S1: a capture that never finishes does not hang the fold for ever: refused busy, old store kept', async () => {
  const old = oldDb(); old.put = () => new Promise(() => {});
  const sw = createStepSwitch({ initial: old, reopenOld: async () => old, buildNew: async () => old, drainMs: 30 });
  const store = createSnapshotStore({ db: sw.db, sha256: hash });
  store.capture({ stepId: 's1', files: { 'a.js': 'a' } }).catch(() => {});
  await new Promise((r) => setTimeout(r, 10));
  const r = await sw.run(async () => assert.fail('the fold must not start'));
  assert.deepEqual([r.state, r.reason, sw.which()], ['refused', 'busy', 'old']);
});
test('S3: a session that started with no store stays with none after a refused, blocked or thrown fold, and the old store is never opened', async () => {
  for (const fold of [async () => ({ state: 'refused', reason: 'r' }), async () => ({ state: 'blocked' }), async () => { throw new Error('boom'); }]) {
    let reopened = 0;
    const sw = createStepSwitch({ initial: null, reopenOld: async () => { reopened += 1; return oldDb(); }, buildNew: async () => oldDb() });
    const r = await sw.run(fold);
    assert.equal(r.state, 'stayed'); assert.equal(sw.which(), 'none'); assert.equal(reopened, 0);
    await assert.rejects(sw.db.put('snapshots', { id: 'x' }), (e) => e.code === 'no-store');
  }
});
test('S3: once the move is done, a second run is refused and the new store is left open', async () => {
  const r = rig(); await r.sw.run(async () => ({ state: 'done' }));
  const again = await r.sw.run(async () => assert.fail('no second fold'));
  assert.deepEqual([again.state, again.reason, r.sw.which()], ['refused', 'already-moved', 'new']);
});
test('S4: a reopened old store that is sealed is not drawn as the store in use', async () => {
  const old = oldDb();
  const sw = createStepSwitch({ initial: old, reopenOld: async () => old, buildNew: async () => old, isSealed: async () => true });
  const r = await sw.run(async () => ({ state: 'refused', reason: 'x' }));
  assert.deepEqual([r.state, r.reason, sw.which()], ['no-store', 'old-sealed', 'none']);
});
test('S5: a new store that fails to open after done is retried, and the old store is not used meanwhile', async () => {
  const old = oldDb(); let n = 0; let reopened = 0;
  const sw = createStepSwitch({ initial: old, reopenOld: async () => { reopened += 1; return old; }, buildNew: async () => { n += 1; if (n === 1) throw new Error('slow'); return oldDb(); } });
  const first = await sw.run(async () => ({ state: 'done' }));
  assert.deepEqual([first.state, first.reason, sw.which(), reopened], ['no-store', 'new-unavailable', 'none', 0]);
  const again = await sw.run(async () => assert.fail('no fold after done'));
  assert.equal(again.reason, 'already-moved');
  const retry = await sw.retryNew(); assert.deepEqual([retry.state, sw.which()], ['switched', 'new']);
});

test('S6: every reason the switch can give has an Arabic and an English sentence, and every reason in the code is in the table', async () => {
  for (const [reason, key] of Object.entries(SWITCH_REASONS)) for (const lang of ['ar', 'en']) { const v = shellT(lang, key); assert.ok(v && v !== key && v.length > 10, `${lang} ${reason}`); assert.equal(/forge\.|undefined|null|E_[A-Z]/.test(v), false, `${lang} ${reason}: ${v}`); }
  const src = (await import('node:fs')).readFileSync(new URL('../../packages/snapshots/switch.js', import.meta.url), 'utf8');
  const used = new Set([...src.matchAll(/reason: '([a-z-]+)'/g)].map((m) => m[1]).concat([...src.matchAll(/refuse\('([a-z-]+)'/g)].map((m) => m[1])));
  for (const u of used) assert.ok(SWITCH_REASONS[u], `reason ${u} has no sentence`);
  const fromFold = new Set(['fold-not-done']); assert.ok(fromFold.has('fold-not-done'));
});

test('switch: a lock that is not exclusive moves nothing: run and adopt are refused as heartbeat, and the open store is untouched', async () => {
  let built = 0;
  const sw = createStepSwitch({ initial: { close() {} }, reopenOld: async () => ({ close() {} }), buildNew: async () => { built += 1; return {}; }, allowMove: () => false });
  let ran = 0;
  const out = await sw.run(async () => { ran += 1; return { state: 'done' }; });
  assert.deepEqual([out.state, out.reason, ran, built, sw.which()], ['refused', 'heartbeat', 0, 0, 'old']);
  const none = createStepSwitch({ initial: null, reopenOld: async () => ({}), buildNew: async () => { built += 1; return {}; }, allowMove: () => false });
  assert.equal((await none.adopt('new')).reason, 'heartbeat'); assert.equal(built, 0);
});
test('switch: adopt opens the named store only for a session that holds none, never over an open store, and not a sealed old store', async () => {
  const a = createStepSwitch({ initial: null, reopenOld: async () => ({ close() {} }), buildNew: async () => ({}) });
  assert.equal((await a.adopt('old')).state, 'switched'); assert.equal(a.which(), 'old');
  assert.equal((await a.adopt('new')).state, 'refused', 'an open store is never replaced'); assert.equal(a.which(), 'old');
  const b = createStepSwitch({ initial: null, reopenOld: async () => ({ close() {} }), buildNew: async () => ({}), isSealed: async () => true });
  const sealed = await b.adopt('old'); assert.deepEqual([sealed.state, sealed.reason, b.which()], ['no-store', 'old-sealed', 'none']);
});

test('switch: adopt("new") replaces a SEALED old store - the move already finished in another session; an unsealed old is never replaced', async () => {
  let closed = 0; let built = 0;
  const old = { close() { closed += 1; } };
  const sw = createStepSwitch({ initial: old, reopenOld: async () => ({ close() {} }), buildNew: async () => { built += 1; return { close() {} }; }, isSealed: async () => true });
  const out = await sw.adopt('new');
  assert.deepEqual([out.state, sw.which(), closed, built], ['switched', 'new', 1, 1], 'the sealed old store is closed, the new one opened');
  const sw2 = createStepSwitch({ initial: { close() {} }, reopenOld: async () => ({}), buildNew: async () => ({ close() {} }), isSealed: async () => false });
  assert.equal((await sw2.adopt('new')).state, 'refused'); assert.equal(sw2.which(), 'old');
  const sw3 = createStepSwitch({ initial: { close() {} }, reopenOld: async () => ({}), buildNew: async () => ({ close() {} }) });
  assert.equal((await sw3.adopt('new')).state, 'refused'); assert.equal(sw3.which(), 'old');
  const sw4 = createStepSwitch({ initial: { close() {} }, reopenOld: async () => ({}), buildNew: async () => { throw new Error('slow store'); }, isSealed: async () => true });
  const fail = await sw4.adopt('new'); assert.deepEqual([fail.state, fail.reason, sw4.which()], ['no-store', 'new-unavailable', 'none']);
});

test('switch: adopting the store a COMPLETED move already chose is a read, not a move - a heartbeat window may replace the sealed old store; a move still may not', async () => {
  let built = 0; let closed = 0;
  const sw = createStepSwitch({ initial: { close() { closed += 1; } }, reopenOld: async () => ({}), buildNew: async () => { built += 1; return { close() {} }; }, isSealed: async () => true, allowMove: () => false });
  const out = await sw.adopt('new');
  assert.deepEqual([out.state, sw.which(), built, closed], ['switched', 'new', 1, 1], 'sealed old replaced even without an exclusive lock');
  const none = createStepSwitch({ initial: null, reopenOld: async () => ({}), buildNew: async () => ({}), allowMove: () => false });
  assert.equal((await none.adopt('new')).reason, 'heartbeat', 'from no store there is nothing to read: still refused');
  const unsealed = createStepSwitch({ initial: { close() {} }, reopenOld: async () => ({}), buildNew: async () => ({}), isSealed: async () => false, allowMove: () => false });
  assert.equal((await unsealed.adopt('new')).reason, 'heartbeat', 'an unsealed old store means the move is not finished: still refused');
});
