// The boot wiring for the Steps-move launcher: the launcher is created in boot once BOTH the database handle and the key store
// exist, whichever arrives first; canWrite comes from the handle's mode and whenWritable through writerOf, never a re-acquired
// lock; the localStorage hint is written at the cutover and removed by uncutover/clearHint; and the backup panel is registered
// in the same commit, with its restore handed the handle's REAL lock mode (D5). The boot script runs for real in a vm window.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { keyStoreTarget } from '../../packages/persistence/snapshot-fold-targets.js';
import { writerOf } from '../../packages/persistence/lock.js';

const SRC = readFileSync('core/forge-persistence-boot.js', 'utf8');
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const deferred = () => { let resolve; let reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

const rwHandle = () => ({ mode: 'read-write', lockMechanism: 'navigator.locks', whenWritable: Promise.resolve(), onFlushFailure: () => () => {}, flush: async () => {}, close: async () => {} });

function run({ dbPromise, keyStore, lang = 'ar' } = {}) {
  const ls = new Map();
  // A browser that has saved before: these tests are about what the boot does once the database opens, and a first visit
  // now opens nothing at all (tests/persistence/boot-lazy.test.js holds that side).
  ls.set('forge.savedOnce', '1700000000000');
  const panels = {};
  const captured = {};
  const kv = keyStore || { available: true, get: async () => null, set: async () => {}, keys: async () => [], apply: async () => {} };
  // The REAL snapshot adapter is frozen (Object.freeze in packages/snapshots/idb.js): the wiring must not try to mutate it.
  const oldAdapter = Object.freeze({ async get() { return null; }, async put() {}, async del() {}, async all() { return []; }, async sealed() { return false; }, close() { oldAdapterClosed = true; } });
  let oldAdapterClosed = false;
  const stubLauncher = { db: { kind: 'switch-db' }, view: async () => ({}), act: async () => ({}), open: async () => { captured.opened = (captured.opened || 0) + 1; return { state: 1 }; }, store: () => 'old' };
  const win = {
    setTimeout: (f, ms) => (ms > 2000 ? 0 : setTimeout(f, ms)),
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { readyState: 'complete', getElementById: () => null, createElement: () => ({ setAttribute() {} }) },
    indexedDB: null,
    console: { warn() {}, log() {} },
    ForgeOpenRestoreGate: () => {},
    Forge: { storage: { flushPendingMirror() {}, dropPendingMirror() {} }, ui: { registerSettingsPanel: (id, order, fn) => { panels[id] = fn; } } },
    ForgeToolRuntime: { shellLang: () => lang, shellT: (l, k) => k },
    ForgeSnapshots: {
      openSnapshotDb: async () => { captured.openedOld = (captured.openedOld || 0) + 1; return oldAdapter; },
      idbFoldSource: (i) => { captured.sourceInput = i; return { fake: 'source' }; },
      keyStoreStepAdapter: (i) => ({ fake: 'new', i }),
    },
    ForgeV6Persistence: {
      openDatabase: () => (dbPromise || Promise.resolve(rwHandle())),
      openKeyStore: async () => kv,
      IMPORT_MARKER_KEY: 'm',
      readMarker: () => null,
      parseMarker: () => null,
      sweepStage: async () => ({ swept: 0, reason: null }),
      materialise: async () => ({ materialised: false, reason: 'in-sync', keys: [], at: null }),
      verifyStore: async () => ({ ok: true }),
      copyTime: () => 't',
      keyStoreTarget,
      writerOf,
      backupHash: (t) => t,
      createFoldLauncher: (input) => { captured.input = input; return stubLauncher; },
      listBackups: async () => ({ backups: [], rollback: null }),
      renderBackupPanel: (a) => { captured.panel = a; },
      restoreBackup: async (a) => { captured.restore = a; return { state: 'done' }; },
      refusalOf: () => 'failed',
    },
  };
  win.window = win;
  vm.runInNewContext(SRC, win);
  return { win, panels, captured, ls, stubLauncher, oldAdapter, oldAdapterClosed: () => oldAdapterClosed };
}

test('boot: the launcher is created once the database handle and the key store both exist, with the real deps', async () => {
  const { win, panels, captured, ls, stubLauncher, oldAdapter } = run();
  await tick();
  assert.equal(win.ForgeStepsLauncher, stubLauncher, 'the page is handed the launcher');
  assert.equal(await win.ForgeStepsLauncherReady, stubLauncher, 'the readiness promise settles with it');
  const i = captured.input;
  assert.ok(i, 'createFoldLauncher was called');
  assert.equal(typeof i.initial.close, 'function', 'the switch initial is closable');
  assert.equal(i.initial.get, oldAdapter.get, 'the initial wraps the old adapter the page opened');
  assert.equal(i.lockMechanism, 'navigator.locks', 'the mechanism comes from the database handle');
  assert.equal(i.lockElsewhere, false);
  assert.equal(i.canWrite(), true, 'a read-write handle can write');
  assert.equal(i.keyStore(), 'ok');
  assert.equal(typeof i.isSealed, 'function');
  assert.equal(typeof i.buildNew, 'function');
  assert.equal(typeof i.reopenOld, 'function');
  assert.equal(i.hint, false);
  await i.cutover();
  assert.equal(ls.get('forge.steps.switched'), '1', 'the cutover writes the hint');
  await i.uncutover();
  assert.equal(ls.has('forge.steps.switched'), false, 'the uncutover removes it');
  await i.cutover(); await i.clearHint();
  assert.equal(ls.has('forge.steps.switched'), false, 'the reset clears it');
  assert.equal(typeof panels['step-backups'], 'function', 'the backup panel is registered in the same commit');
  assert.ok(captured.opened >= 1, 'open() ran: a half-finished move is finished at open (D8)');
});

test('boot: whichever arrives first - no launcher before both, one once both are there', async () => {
  const db = deferred();
  const a = run({ dbPromise: db.promise });
  await tick();
  assert.equal(a.win.ForgeStepsLauncher, undefined, 'the key store alone is not enough');
  db.resolve(rwHandle());
  await tick();
  assert.equal(a.win.ForgeStepsLauncher, a.stubLauncher, 'the launcher follows the database handle');
});

test('boot: canWrite is live through writerOf - a read-only window cannot write, and can after the takeover', async () => {
  const wp = deferred();
  const ro = { mode: 'read-only', lockMechanism: 'navigator.locks', whenWritable: wp.promise, onFlushFailure: () => () => {}, flush: async () => {}, close: async () => {} };
  const { captured } = run({ dbPromise: Promise.resolve(ro) });
  await tick();
  assert.ok(captured.input, 'the launcher exists');
  assert.equal(captured.input.lockElsewhere, true, 'a read-only window names the lock elsewhere');
  assert.equal(captured.input.canWrite(), false, 'no write while read-only');
  wp.resolve(ro);
  await tick();
  assert.equal(captured.input.canWrite(), true, 'the granted lock turns canWrite true without a new lock');
});

test('boot: an unavailable key store still gets the launcher, with keyStore saying unavailable', async () => {
  const { captured } = run({ keyStore: { available: false, reason: 'open-failed', get: async () => { throw new Error('no'); }, keys: async () => [], apply: async () => {} } });
  await tick();
  assert.ok(captured.input, 'state 11 needs the launcher');
  assert.equal(captured.input.keyStore(), 'unavailable');
});

test('boot: when the database never opens, readiness settles null and no launcher exists', async () => {
  const { win } = run({ dbPromise: Promise.reject(new Error('no database')) });
  await tick();
  assert.equal(win.ForgeStepsLauncher, undefined);
  assert.equal(await win.ForgeStepsLauncherReady, null);
});

test('boot: the backup panel draws with the real lock - a read-only window gets no restore button, and a restore runs with the handle mode (D5)', async () => {
  const { win, panels, captured } = run();
  await tick();
  const box = {};
  panels['step-backups'](box);
  await tick();
  assert.equal(captured.panel.canWrite, true, 'the writer sees the buttons');
  win.ForgePersistence = { mode: 'read-only', lockMechanism: 'navigator.locks', whenWritable: new Promise(() => {}), onFlushFailure: () => () => {} };
  panels['step-backups'](box);
  await tick();
  assert.equal(captured.panel.canWrite, false, 'a read-only window sees the reason, not a button');
  captured.panel.onRestore('b1');
  await tick();
  assert.equal(captured.restore.lock.mode, 'read-only', 'the engine is handed the real lock mode and refuses itself');
});

test('boot: a read-only window that is granted the lock adopts the finished move AT the grant (view runs and the panel redraws), not only when something later asks', async () => {
  const gate = deferred();
  const handle = { ...rwHandle(), mode: 'read-only', whenWritable: gate.promise };
  const { win, stubLauncher } = run({ dbPromise: Promise.resolve(handle) });
  let views = 0; let redraws = 0;
  stubLauncher.view = async () => { views += 1; return {}; };
  win.Forge.snapshots = { redraw: () => { redraws += 1; } };
  await tick();
  const before = views; // the boot's own open() may read once; the grant must add one
  gate.resolve();
  await tick();
  assert.ok(views > before, 'the grant triggered a view() read, which is where adoption of a finished move happens');
  assert.ok(redraws >= 1, 'and the panel was redrawn over it');
});

test('boot: a read-only window that is never granted the lock does not read on its own', async () => {
  const gate = deferred();
  const handle = { ...rwHandle(), mode: 'read-only', whenWritable: gate.promise };
  const { win, stubLauncher } = run({ dbPromise: Promise.resolve(handle) });
  let views = 0; stubLauncher.view = async () => { views += 1; return {}; };
  win.Forge.snapshots = { redraw() {} };
  await tick(); await tick();
  assert.equal(views, 0);
});
