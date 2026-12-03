// The one call site that routes Steps through the step switch: with a launcher the page was handed (root.ForgeStepsLauncher,
// created by boot), ensureSnapshots builds the snapshot store over launcher.db - the switch's forwarding db - and never opens
// its own adapter. With no launcher (ForgeStepsLauncherReady settles null) the old path opens the adapter directly, unchanged.
// While the readiness promise is still pending, the store waits for it rather than opening a second adapter beside the switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { renderPanel } from '../../packages/tool-runtime/panel.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { MESSAGES } from '../../packages/tool-runtime/strings.js';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { createPageSnapshots } from '../../packages/snapshots/page.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function memoryDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() };
  return {
    data,
    async get(store, key) { return data[store].has(key) ? JSON.parse(JSON.stringify(data[store].get(key))) : null; },
    async put(store, value) { data[store].set(value.id, JSON.parse(JSON.stringify(value))); return value.id; },
    async del(store, key) { data[store].delete(key); },
    async all(store) { return [...data[store].values()].map((v) => JSON.parse(JSON.stringify(v))); },
  };
}

/** The switch's forwarding db, over memory, recording every call so the test sees which db the store used. */
function switchDb() {
  const inner = memoryDb(); const calls = [];
  return {
    calls,
    hold() { calls.push('hold'); return () => {}; },
    async get(s, k) { calls.push('get:' + s); return inner.get(s, k); },
    async put(s, v) { calls.push('put:' + s); return inner.put(s, v); },
    async del(s, k) { calls.push('del:' + s); return inner.del(s, k); },
    async all(s) { calls.push('all:' + s); return inner.all(s); },
    close() {},
  };
}

function shell() {
  const mk = (tag) => ({
    tagName: tag, attrs: {}, children: [], textContent: '', className: '', id: '',
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    replaceChildren() { this.children = []; },
    addEventListener() {},
  });
  const body = mk('body');
  const nav = mk('nav'); nav.setAttribute('id', 'nav'); body.appendChild(nav);
  const main = mk('main'); body.appendChild(main);
  const walk = (n, fn) => { if (fn(n)) return n; for (const c of n.children || []) { const f = walk(c, fn); if (f) return f; } return null; };
  const doc = {
    readyState: 'complete', body,
    createElement: mk,
    addEventListener() {},
    getElementById: (id) => walk(body, (n) => n.id === id),
    querySelector: (sel) => (sel === 'main' ? walk(body, (n) => n.tagName === 'main') : null),
  };
  return { doc, body, nav, main, walk };
}

async function mountPage({ launcher, ready } = {}) {
  const s = shell();
  const files = { 'app.js': 'v1' };
  const snaps = [];
  const oldDb = memoryDb();
  let openedOld = 0;
  const store = { map: {} };
  const Forge = { tools: { run: () => ({ ok: true }), configure() {} }, state: { snaps, hist: [{ role: 'user', content: 'build me a page' }], getFiles: () => files } };
  const sandbox = {
    Forge,
    ForgeToolRuntime: { renderPanel, TOOL_RECORDS },
    ForgeToolStrings: { readLang: () => 'ar', t: (lang, key, params) => MESSAGES[lang][key].replace(/\{(\w+)\}/g, (w, n) => String((params || {})[n] ?? w)) },
    ...(launcher ? { ForgeStepsLauncher: launcher } : {}),
    ...(ready ? { ForgeStepsLauncherReady: ready } : {}),
    ForgeSnapshots: {
      openSnapshotDb: () => { openedOld += 1; return Promise.resolve(oldDb); },
      createSnapshotStore, createPageSnapshots, DB_NAME: 'forge-snapshots',
    },
    document: s.doc,
    localStorage: { getItem: (k) => (k in store.map ? store.map[k] : null), setItem: (k, v) => { store.map[k] = String(v); }, removeItem: (k) => { delete store.map[k]; } },
    save: () => {},
    render: () => {},
    addEventListener() {},
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('core/forge-tools-ui.js'), sandbox);
  await tick();
  return { sandbox, Forge, files, snaps, oldDb, openedOld: () => openedOld, shell: s };
}

/** One real step through V5's own boundary: undo copy, file change, app save. */
async function oneStep(env) {
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  env.files['app.js'] = 'v2';
  env.sandbox.save();
  await tick();
}

test('switch mount: with a launcher handed to the page, the snapshot store is built over launcher.db and the old adapter is never opened', async () => {
  const db = switchDb();
  const env = await mountPage({ launcher: { db } });
  assert.equal(env.Forge.snapshots.ready(), true, 'the store opened');
  assert.equal(env.openedOld(), 0, 'ensureSnapshots did not open its own adapter beside the switch');
  await oneStep(env);
  const step = await env.Forge.snapshots.current();
  assert.ok(step, 'the step is recorded');
  assert.ok(db.calls.includes('put:snapshots'), `the step landed through the switch db: ${db.calls.join(',')}`);
  assert.equal(env.oldDb.data.snapshots.size, 0, 'nothing wrote to a private adapter');
});

test('switch mount: with readiness settled null, the old adapter path is unchanged', async () => {
  const env = await mountPage({ ready: Promise.resolve(null) });
  assert.equal(env.Forge.snapshots.ready(), true);
  assert.equal(env.openedOld(), 1, 'the old adapter opened directly, as before the switch existed');
  await oneStep(env);
  assert.ok(await env.Forge.snapshots.current(), 'a step records');
});

test('switch mount: while readiness is pending the store waits, then builds over the launcher that arrives', async () => {
  let settle;
  const ready = new Promise((r) => { settle = r; });
  const env = await mountPage({ ready });
  await tick();
  assert.equal(env.Forge.snapshots.ready(), false, 'not ready yet: it is waiting, not opening a second adapter');
  assert.equal(env.openedOld(), 0);
  const db = switchDb();
  settle({ db });
  await tick(60);
  assert.equal(env.Forge.snapshots.ready(), true);
  assert.equal(env.openedOld(), 0);
  await oneStep(env);
  assert.ok(db.calls.includes('put:snapshots'), 'the step landed through the switch db');
});

test('switch mount: no launcher and no readiness promise at all (a page without boot) keeps the old path', async () => {
  const env = await mountPage({});
  assert.equal(env.Forge.snapshots.ready(), true);
  assert.equal(env.openedOld(), 1);
});

test('ForgeSnapshots exposes the fold source and the key-store step adapter the boot wiring needs', async () => {
  await import('../../packages/tool-runtime/browser-entry.js');
  const S = globalThis.ForgeSnapshots;
  assert.ok(S, 'the entry ran');
  assert.equal(typeof S.idbFoldSource, 'function', 'the real old-store fold source');
  assert.equal(typeof S.keyStoreStepAdapter, 'function', 'the adapter the moved steps are written through');
});
