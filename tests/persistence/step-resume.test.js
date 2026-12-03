// D5 (canWrite from the real lock) and D8 (resume at open): what each does against the real lock handles and the real engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { acquireInstanceLock, writerOf } from '../../packages/persistence/lock.js';
import { resumeAtOpen } from '../../packages/persistence/step-resume.js';
import { memoryTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';
import { runFold, readStepFacts } from '../../packages/persistence/snapshot-fold.js';
import { decideStepStore } from '../../packages/persistence/step-store-states.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');

test('D5: a read-write handle writes; a missing or odd handle never does', () => {
  assert.equal(writerOf({ mode: 'read-write', release() {} }).canWrite(), true);
  for (const bad of [null, undefined, {}, 'x', { mode: 'read-only' }]) assert.equal(writerOf(bad).canWrite(), false);
});
test('D5: a read-only window becomes the writer only when the lock is granted, and stops being it when it releases', async () => {
  let grant; const lock = { mode: 'read-only', whenWritable: new Promise((r) => { grant = r; }), release() {} };
  const w = writerOf(lock);
  assert.equal(w.canWrite(), false);
  grant(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(w.canWrite(), true, 'the handle still says read-only; the grant is what counts');
  lock.release();
  assert.equal(w.canWrite(), false);
});
test('D5: with the real lock module (no lock API here): the first window writes, a second does not', async () => {
  const a = await acquireInstanceLock('d5-test-db');
  const wa = writerOf(a);
  assert.equal(wa.canWrite(), a.mode === 'read-write');
  a.release();
  assert.equal(wa.canWrite(), false);
});

const fixture = () => ({ blobs: [], snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1, order: 1, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }], journal: [], meta: [{ id: 'usage', bytes: 0, order: 1 }] });
const lock = { mode: 'read-write' };
const crashAt = (name) => { let fired = false; return (n) => { if (n === name && !fired) { fired = true; throw new Error(`crash@${name}`); } }; };
async function stopped(point) {
  const target = memoryTarget(); await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(fixture()); let calls = 0; let t = 10000;
  const run = (o = {}) => runFold({ source, target, hash, lock, cutover: async () => { calls += 1; }, now: () => ++t, keepOld: true, ...o });
  await assert.rejects(run({ hook: crashAt(point) }), /crash/);
  const facts = (extra = {}) => readStepFacts({ source, target, hash, keyStore: 'ok', ...extra });
  return { run, facts, calls: () => calls, source, target };
}

test('D8: state 5 (cutover recorded, not sealed) is finished at open without calling the cutover again', async () => {
  const r = await stopped('after-cutover');
  const out = await resumeAtOpen({ facts: await r.facts(), run: (o) => r.run(o) });
  assert.deepEqual([out.attempted, out.resumeFailed, out.result.state], [true, false, 'done']);
  assert.equal(r.calls(), 1, 'the callback ran once, before the stop');
  assert.equal(decideStepStore(await r.facts()).state, 7);
});
test('D8: every other stopped state is left to the person: nothing runs at open', async () => {
  for (const point of ['after-manifest', 'after-seal']) {
    const r = await stopped(point); let ran = 0;
    const out = await resumeAtOpen({ facts: await r.facts(), run: async () => { ran += 1; return { state: 'done' }; } });
    assert.deepEqual([out.attempted, ran], [false, 0], point);
  }
  const r = await stopped('after-callback'); let ran = 0; // the callback returned but the record did not land: cutover-unsure, never unattended
  await r.target.transaction((tx) => tx.delete('meta', 'fold:cutover'));
  const out = await resumeAtOpen({ facts: await r.facts(), run: async () => { ran += 1; return { state: 'done' }; } });
  assert.deepEqual([out.attempted, ran], [false, 0]);
});
test('D8: a resume that does not finish is reported as failed, and the next decision holds the store (no retry loop)', async () => {
  const r = await stopped('after-cutover'); let ran = 0;
  const out = await resumeAtOpen({ facts: await r.facts(), run: async () => { ran += 1; return { state: 'refused', reason: 'seal-missing' }; } });
  assert.deepEqual([out.attempted, out.resumeFailed, ran], [true, true, 1]);
  const d = decideStepStore(await r.facts({ resumeFailed: out.resumeFailed }));
  assert.deepEqual([d.state, d.variant, d.store, d.action], [5, 'resume-failed', 'none', 'continue']);
  const thrown = await resumeAtOpen({ facts: await r.facts(), run: async () => { throw new Error('boom'); } });
  assert.deepEqual([thrown.attempted, thrown.resumeFailed], [true, true]);
  const again = await resumeAtOpen({ facts: await r.facts({ resumeFailed: true }), run: async () => assert.fail('no second unattended try') });
  assert.equal(again.attempted, false);
});
test('D8: the engine itself refuses an unattended run that would re-enter an unsure cutover', async () => {
  const r = await stopped('after-callback'); await r.target.transaction((tx) => tx.delete('meta', 'fold:cutover'));
  const res = await r.run({ unattended: true });
  assert.deepEqual([res.state, res.reason], ['refused', 'cutover-unsure']); assert.equal(r.calls(), 1);
});

test('D5: two windows on one lock: only one is ever the writer (the lock is held for the whole page life, so the second stays read-only)', async () => {
  // A minimal navigator.locks: exclusive named locks, ifAvailable, queueing. The module reads it through globalThis.
  const held = new Map(); const queue = new Map();
  const grant = (name, cb) => { held.set(name, true); const p = Promise.resolve(cb({ name })); p.finally(() => { held.delete(name); const next = (queue.get(name) || []).shift(); if (next) grant(name, next); }); };
  const locks = { request(name, opts, cb) { return new Promise((resolve) => {
    if (opts && opts.ifAvailable) { if (held.get(name)) { resolve(cb(null)); } else { grant(name, cb); resolve(); } return; }
    if (held.get(name)) { (queue.get(name) || queue.set(name, []).get(name)).push(cb); resolve(); } else { grant(name, cb); resolve(); }
  }); } };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  try {
    const a = await acquireInstanceLock('two-window-db'); const b = await acquireInstanceLock('two-window-db');
    const wa = writerOf(a); const wb = writerOf(b);
    assert.deepEqual([a.mode, b.mode, wa.canWrite(), wb.canWrite()], ['read-write', 'read-only', true, false]);
    assert.equal(wa.canWrite() && wb.canWrite(), false, 'never both');
  } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete globalThis.navigator; }
});
