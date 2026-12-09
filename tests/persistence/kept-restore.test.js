// The way back: a kept-aside copy put where the app reads it. `kept-copy.js` proves the reading half and saves the work to a
// file; this file pins the writing half, which is the one that can lose something if it is wrong. Every test here is about a
// rule that would otherwise be a promise in a comment: nothing is written without the second press, nothing is overwritten
// without a copy of what was there, every write is read back, and a kept copy is never deleted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { KEPT_PREFIX } from '../../packages/persistence/kept-copy.js';
import { planRestore, restoreKeptCopy, restoreTarget, beforeRestoreName, WORK_KEYS } from '../../packages/persistence/kept-restore.js';
import { SHELL_STRINGS } from '../../packages/tool-runtime/shell.js';

/** The app's own copy: the same three methods localStorage has, in memory. */
function fakeRaw(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(k); },
    get size() { return map.size; },
    keys: () => [...map.keys()],
    get raw() { return map; },
  };
}

const KEPT_ONLY = { 'forge.unreadable.forge.files': '{"a.js":"1"}', 'forge.unreadable.forge.hist': '[]' };

test('a kept name resolves to the key it was taken from, and a name that says nothing resolves to nothing', () => {
  assert.equal(restoreTarget('forge.unreadable.forge.files'), 'forge.files');
  assert.equal(restoreTarget('forge.unreadable.forge.v6.planning'), 'forge.v6.planning');
  // A name that collided carries the time it was kept, after a dot.
  assert.equal(restoreTarget('forge.unreadable.forge.files.1765000000000'), 'forge.files');
  // Nothing to go back to: no key named, a key outside this app, or a name that is not a kept one.
  assert.equal(restoreTarget('forge.unreadable.'), null);
  assert.equal(restoreTarget('forge.unreadable.notes'), null);
  assert.equal(restoreTarget('forge.files'), null);
  assert.equal(restoreTarget('forge.unreadable.before-restore.forge.files.1'), null);
  assert.equal(restoreTarget(/** @type {any} */ (null)), null);
  assert.equal(beforeRestoreName('forge.files', 7), KEPT_PREFIX + 'before-restore.forge.files.7');
});

test('a plan reads both sides and counts what a restore would do, without writing', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY, 'forge.files': 'live-different', 'forge.unreadable.notes': 'x' });
  const raw = fakeRaw({ 'forge.hist': '[]' });
  const plan = await planRestore({ store, raw });
  assert.equal(plan.available, true);
  const byName = Object.fromEntries(plan.entries.map((e) => [e.name, e.state]));
  assert.equal(byName['forge.unreadable.forge.files'], 'differs', 'the store holds other text');
  assert.equal(byName['forge.unreadable.forge.hist'], 'missing', 'the app copy has it, the store does not: a gap to fill');
  assert.equal(byName['forge.unreadable.notes'], 'unknown', 'no project key behind it');
  assert.deepEqual(plan.counts, { missing: 1, same: 0, differs: 1, unknown: 1, total: 3 });
  // The plan wrote nothing anywhere.
  assert.equal(await store.get('forge.files'), 'live-different');
  assert.equal(raw.getItem('forge.files'), null);
});

test('a kept copy that is already in place is "same" on both sides, so the panel offers nothing', async () => {
  const store = memoryKeyStore({ 'forge.unreadable.forge.files': '{"a":1}', 'forge.files': '{"a":1}' });
  const raw = fakeRaw({ 'forge.files': '{"a":1}' });
  const plan = await planRestore({ store, raw });
  assert.equal(plan.counts.same, 1);
  assert.equal(plan.counts.missing + plan.counts.differs, 0);
});

test('without the second press nothing is written, and the refusal says why', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY });
  const raw = fakeRaw();
  const out = await restoreKeptCopy({ store, raw });
  assert.equal(out.refused, 'no-confirm');
  assert.deepEqual(out.wrote, []);
  assert.equal(await store.get('forge.files'), null);
  assert.equal(raw.getItem('forge.files'), null);
});

test('a missing key is put back into the store and the app copy, and read back on both sides', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY });
  const raw = fakeRaw();
  const out = await restoreKeptCopy({ store, raw, confirm: true, now: 1765000000000 });
  assert.equal(out.complete, true);
  assert.deepEqual(out.wrote.sort(), ['forge.files', 'forge.hist']);
  assert.equal(await store.get('forge.files'), '{"a.js":"1"}');
  assert.equal(raw.getItem('forge.files'), '{"a.js":"1"}');
  assert.equal(raw.getItem('forge.hist'), '[]');
  // The kept copies are all still there: a restore is additive.
  assert.equal(await store.get('forge.unreadable.forge.files'), '{"a.js":"1"}');
  assert.equal(await store.get('forge.unreadable.forge.hist'), '[]');
});

test('a key holding different text is left alone unless the person asks for replacement', async () => {
  const store = memoryKeyStore({ 'forge.unreadable.forge.files': 'kept', 'forge.files': 'live' });
  const raw = fakeRaw({ 'forge.files': 'live' });
  const out = await restoreKeptCopy({ store, raw, confirm: true });
  assert.deepEqual(out.skipped, ['forge.files']);
  assert.deepEqual(out.wrote, []);
  assert.equal(await store.get('forge.files'), 'live');
  assert.equal(raw.getItem('forge.files'), 'live');
  assert.equal(out.complete, true, 'nothing failed; there was simply nothing allowed to be written');
});

test('replacing keeps the live text aside first, and the aside is read back before the key is touched', async () => {
  const store = memoryKeyStore({ 'forge.unreadable.forge.files': 'kept', 'forge.files': 'live' });
  const raw = fakeRaw({ 'forge.files': 'live' });
  const out = await restoreKeptCopy({ store, raw, confirm: true, replace: true, now: 1765000000000 });
  assert.equal(out.complete, true);
  assert.deepEqual(out.wrote, ['forge.files']);
  const aside = beforeRestoreName('forge.files', 1765000000000);
  assert.deepEqual(out.keptAside, [aside]);
  assert.equal(await store.get(aside), 'live', 'the value that was there is kept');
  assert.equal(await store.get('forge.files'), 'kept');
  assert.equal(raw.getItem('forge.files'), 'kept');
});

test('a keep-aside that does not verify stops that key instead of losing what is there', async () => {
  const backing = memoryKeyStore({ 'forge.unreadable.forge.files': 'kept', 'forge.files': 'live' });
  const raw = fakeRaw({ 'forge.files': 'live' });
  // The store has no room for the aside: the value that is there cannot be kept, so it must not be replaced.
  const store = {
    available: true,
    keys: () => backing.keys(),
    get: (k) => backing.get(k),
    set: async (k, v) => {
      if (String(k).startsWith(KEPT_PREFIX + 'before-restore.')) throw new Error('no-room');
      return backing.set(k, v);
    },
    apply: (change) => backing.apply(change),
  };
  const out = await restoreKeptCopy({ store, raw, confirm: true, replace: true, now: 1765000000000 });
  assert.equal(out.complete, false);
  assert.deepEqual(out.wrote, []);
  assert.deepEqual(out.failed, [{ key: 'forge.files', side: 'keep-aside', why: 'not-kept' }]);
  assert.equal(await backing.get('forge.files'), 'live');
  assert.equal(raw.getItem('forge.files'), 'live');
});

test('a store write that does not verify is a failure named by key, never a quiet success', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY });
  const raw = fakeRaw();
  store.failApply(1); // the one atomic apply fails; the per-key path then runs and succeeds
  const out = await restoreKeptCopy({ store, raw, confirm: true, now: 1765000000000 });
  assert.equal(out.complete, true, 'the fallback path is allowed to be the one that lands');
  assert.deepEqual(out.wrote.sort(), ['forge.files', 'forge.hist']);
  store.disarm();
});

test('a store that refuses every write reports each key and claims nothing', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY });
  const raw = fakeRaw();
  // No atomic apply and no working set: every write is refused.
  store.failApply(1);
  const broken = {
    available: true,
    keys: store.keys.bind(store),
    get: store.get.bind(store),
    set: async () => { throw new Error('refused'); },
  };
  const out = await restoreKeptCopy({ store: broken, raw, confirm: true });
  assert.equal(out.complete, false);
  assert.deepEqual(out.wrote, []);
  assert.deepEqual(out.failed.map((f) => f.key).sort(), ['forge.files', 'forge.hist']);
  assert.ok(out.failed.every((f) => f.side === 'store' && f.why === 'write-failed'));
});

test('an app copy that does not read back what was written is a failure, not a restore', async () => {
  const store = memoryKeyStore({ ...KEPT_ONLY });
  const raw = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const out = await restoreKeptCopy({ store, raw, confirm: true });
  assert.equal(out.complete, false);
  assert.deepEqual(out.wrote, []);
  assert.deepEqual(out.failed.map((f) => [f.key, f.side, f.why]).sort(), [
    ['forge.files', 'app-copy', 'not-verified'],
    ['forge.hist', 'app-copy', 'not-verified'],
  ]);
  // The store side did land, which is said rather than hidden: the work is durable even though the page copy is not.
  assert.equal(await store.get('forge.files'), '{"a.js":"1"}');
});

test('a key with no place in the project is reported and written nowhere', async () => {
  const store = memoryKeyStore({ 'forge.unreadable.notes': 'x', 'forge.unreadable.forge.mem': '{"m":1}' });
  const raw = fakeRaw();
  const out = await restoreKeptCopy({ store, raw, confirm: true });
  assert.deepEqual(out.unknown, ['forge.unreadable.notes']);
  assert.deepEqual(out.wrote, ['forge.mem']);
  assert.equal(raw.getItem('notes'), null);
});

test('no store is said, not drawn as nothing to do', async () => {
  const out = await restoreKeptCopy({ store: null, confirm: true });
  assert.equal(out.available, false);
  assert.equal(out.why, 'no-store');
  const plan = await planRestore({ store: { available: false } });
  assert.equal(plan.available, false);
  assert.equal(plan.why, 'no-store');
});

test('the three keys the app brings back by itself are the ones the boot always sets aside', () => {
  assert.deepEqual([...WORK_KEYS], ['forge.files', 'forge.hist', 'forge.mem']);
});

test('every sentence a restore can draw exists in both languages', () => {
  const keys = ['shell.keptrestore.open', 'shell.keptrestore.confirm', 'shell.keptrestore.replace', 'shell.keptrestore.go',
    'shell.keptrestore.cancel', 'shell.keptrestore.done', 'shell.keptrestore.partial', 'shell.keptrestore.none',
    'shell.keptrestore.failed', 'shell.keptrestore.unknown'];
  for (const lang of ['ar', 'en']) for (const k of keys) assert.equal(typeof SHELL_STRINGS[lang][k], 'string', `${lang} ${k}`);
});
