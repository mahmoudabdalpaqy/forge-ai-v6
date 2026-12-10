// The database is not opened on a first visit. It is the saved project, so an open that is skipped is a restore that does not
// happen; the boot script therefore defers only when there is provably nothing to restore, and these tests hold both sides of
// that: a first visit opens nothing (and so never pulls the 960 KB engine the loader injects), and a browser that has saved
// before opens at boot exactly as it always did.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const SRC = readFileSync('core/forge-persistence-boot.js', 'utf8');

function run({ savedBefore = false, files = false } = {}) {
  const calls = { open: 0, gate: 0 };
  const ls = new Map();
  if (savedBefore) ls.set('forge.savedOnce', '1700000000000');
  if (files) ls.set('forge.files', '{"index.html":"<h1>a</h1>"}');
  const handlers = new Map();
  const win = {
    setTimeout: (f, ms) => (ms > 2000 ? 0 : setTimeout(f, ms)),
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { readyState: 'complete', getElementById: () => null, createElement: () => ({ setAttribute() {} }) },
    indexedDB: null,
    console: { warn() {}, log() {} },
    ForgeOpenRestoreGate: () => { calls.gate++; },
    Forge: {
      storage: { flushPendingMirror() {}, dropPendingMirror() {} },
      events: { on: (name, fn) => { handlers.set(name, fn); } },
    },
    ForgeToolRuntime: { shellLang: () => 'en', shellT: (l, k) => k },
    ForgeV6Persistence: {
      openDatabase: () => { calls.open++; return new Promise(() => {}); },
      openKeyStore: async () => ({ available: false }),
      IMPORT_MARKER_KEY: 'm',
      readMarker: () => null,
      parseMarker: () => null,
      sweepStage: async () => ({ swept: 0, reason: null }),
      copyTime: () => 't',
      materialise: async () => null,
    },
  };
  win.window = win;
  vm.runInNewContext(SRC, win);
  return { calls, ls, handlers, win };
}
const settle = () => new Promise((r) => setTimeout(r, 60));

test('boot: a first visit opens no database at all', async () => {
  const { calls, ls, win } = run();
  await settle();
  assert.equal(calls.open, 0, 'nothing is saved, so there is nothing to restore and the engine must not be loaded');
  assert.equal(calls.gate, 1, 'the shell is usable anyway: the restore gate opens on an empty first visit');
  assert.equal(typeof win.ForgeEnsurePersistence, 'function', 'the deferred open is reachable when something does need storage');
  assert.equal(ls.has('forge.savedOnce'), false, 'the marker is never written before a save, or a first visit would look like a returning one');
});

test('boot: the first successful save opens the database and marks the browser as one that has something to restore', async () => {
  const { calls, ls, handlers } = run();
  await settle();
  assert.equal(calls.open, 0);
  const onSave = handlers.get('project:saved');
  assert.equal(typeof onSave, 'function', 'the boot listens for the app saving a project');
  onSave();
  await settle();
  assert.equal(calls.open, 1, 'a save is a storage use, so the database opens then');
  assert.ok(ls.get('forge.savedOnce'), 'and the marker is written at that moment, not before');
});

test('boot: a browser that has saved before opens at boot, exactly as it always did', async () => {
  const { calls } = run({ savedBefore: true });
  await settle();
  assert.equal(calls.open, 1, 'a returning user is restored on load; deferring must never skip their copy');
});

test('boot: files in the app\'s own copy open at boot even without the marker', async () => {
  const { calls } = run({ files: true });
  await settle();
  assert.equal(calls.open, 1, 'content in the app copy is something to restore, marker or not');
});

test('boot: a localStorage that throws counts as might-have-something and opens', async () => {
  const calls = { open: 0 };
  const win = {
    setTimeout: (f, ms) => (ms > 2000 ? 0 : setTimeout(f, ms)),
    localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { readyState: 'complete', getElementById: () => null, createElement: () => ({ setAttribute() {} }) },
    indexedDB: null,
    console: { warn() {}, log() {} },
    ForgeOpenRestoreGate() {},
    Forge: { storage: { flushPendingMirror() {}, dropPendingMirror() {} }, events: { on() {} } },
    ForgeToolRuntime: { shellLang: () => 'en', shellT: (l, k) => k },
    ForgeV6Persistence: {
      openDatabase: () => { calls.open++; return new Promise(() => {}); },
      openKeyStore: async () => ({ available: false }),
      IMPORT_MARKER_KEY: 'm',
      readMarker: () => null,
      parseMarker: () => null,
      sweepStage: async () => ({ swept: 0, reason: null }),
      copyTime: () => 't',
      materialise: async () => null,
    },
  };
  win.window = win;
  vm.runInNewContext(SRC, win);
  await settle();
  assert.equal(calls.open, 1, 'storage that refuses to be read is not evidence that the browser is empty');
});
