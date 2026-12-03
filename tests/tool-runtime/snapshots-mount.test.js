// P7 post-10, idea 3, slice 2: the snapshots as the page sees them, through the mount script itself - a fake shell, a real
// store over an in-memory database, and V5's own calls. What is pinned here is the wiring, because each rule can break silently:
//   - V5's undo copy (`snaps.push`) starts a step, and the app's `save()` ends it;
//   - a restore pushes the transcript it produced onto that same stack as part of its own work, and that push is NOT a step;
//   - the row is drawn from the step that is actually recorded, in the page's language.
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

/** The database the store needs, in memory: the adapter has its own test; this one is about the mount. */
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

/** A shell with the surface the mount script and the panel touch, plus a #nav and a <main> to mount into. */
function shell() {
  const mk = (tag) => ({
    tagName: tag, attrs: {}, children: [], textContent: '', className: '', id: '',
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
    replaceChildren() { this.children = []; },
    addEventListener() {},
  });
  const body = mk('body');
  const nav = mk('nav');
  nav.setAttribute('id', 'nav');
  body.appendChild(nav);
  const main = mk('main');
  body.appendChild(main);
  const walk = (n, fn) => { if (fn(n)) return n; for (const c of n.children || []) { const f = walk(c, fn); if (f) return f; } return null; };
  const doc = {
    readyState: 'complete',
    body,
    createElement: mk,
    addEventListener() {},
    getElementById: (id) => walk(body, (n) => n.id === id),
    querySelector: (sel) => (sel === 'main' ? walk(body, (n) => n.tagName === 'main') : null),
  };
  return { doc, body, nav, main, walk };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

/** Mount the real mount script over a fake shell, with V5's arrays as the app holds them. */
async function mountPage(options) {
  const o = options || {};
  const s = shell();
  const files = o.files || { 'app.js': 'v1' };
  const hist = o.hist || [{ role: 'user', content: 'build me a page' }];
  const snaps = [];
  const db = memoryDb();
  const Forge = { tools: { run: () => ({ ok: true }), configure() {} }, state: { snaps, hist, getFiles: () => files } };
  const store = { map: o.lang ? { 'forge.ui.lang': o.lang } : {} };
  let saves = 0;
  const sandbox = {
    Forge,
    ForgeToolRuntime: { renderPanel, TOOL_RECORDS },
    ForgeToolStrings: { readLang: (st) => { const v = st && st.getItem('forge.ui.lang'); return v === 'en' || v === 'ar' ? v : 'ar'; }, t: (lang, key, params) => MESSAGES[lang][key].replace(/\{(\w+)\}/g, (w, n) => String((params || {})[n] ?? w)) },
    ...(o.persistence ? { ForgeV6Persistence: o.persistence } : {}),
    ...(o.launcher ? { ForgeStepsLauncher: o.launcher } : {}),
    ForgeSnapshots: { openSnapshotDb: () => Promise.resolve(db), createSnapshotStore, createPageSnapshots, DB_NAME: 'forge-snapshots' },
    document: s.doc,
    localStorage: { getItem: (k) => (k in store.map ? store.map[k] : null), setItem: (k, v) => { store.map[k] = String(v); }, removeItem: (k) => { delete store.map[k]; } },
    save: () => { saves += 1; },
    render: () => {},
    addEventListener() {},
    console,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('core/forge-tools-ui.js'), sandbox);
  await tick();
  return { sandbox, Forge, files, hist, snaps, db, saves: () => saves, shell: s, store };
}

/** The row, as a reader sees it. */
function rowText(s) {
  const section = s.walk(s.body, (n) => n.attrs && n.attrs['data-forge-snapshots'] === '1');
  const lines = [];
  const walk = (n) => { if (n.textContent) lines.push(n.textContent); for (const c of n.children || []) walk(c); };
  if (section) walk(section);
  return { section, lines };
}

test('snapshots mount: V5\'s undo copy starts a step and the app\'s save ends it', async () => {
  const env = await mountPage();
  assert.equal(env.Forge.snapshots.ready(), true, 'the store opened');
  env.Forge.state.snaps.push({ 'app.js': 'v1' }); // the copy V5 takes before a build's files
  env.files['app.js'] = 'v2'; // the build writes
  env.sandbox.save(); // and the app saves
  await tick();
  const step = await env.Forge.snapshots.current();
  assert.ok(step, 'the step is recorded');
  assert.equal(step.id, 'step-1');
  assert.equal(env.saves(), 1, 'the watcher still called the app\'s own save');
  // The row now offers the three restores, in the page's language.
  const row = rowText(env.shell);
  assert.ok(row.section, 'the row is drawn');
  assert.ok(row.lines.includes(MESSAGES.ar['snap.restore.files']), row.lines.join(' | '));
  assert.ok(row.lines.includes(MESSAGES.ar['snap.step'].replace('{n}', '1')), row.lines.join(' | '));
});

test('snapshots mount: a restore\'s own push is not a new step', async () => {
  const env = await mountPage();
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  env.files['app.js'] = 'v2';
  env.hist.push({ role: 'assistant', content: 'here is the page' });
  env.sandbox.save();
  await tick();
  assert.equal((await env.Forge.snapshots.current()).id, 'step-1');
  // The conversation restore pushes the transcript it produced onto V5's own undo stack. That push is the restore's work, not a
  // build: if the watcher took it, "the current step" would move to a step that wrote nothing.
  const out = await env.Forge.snapshots.restore('conversation');
  assert.equal(out.tone, 'ok', [...out.lines].join(' | '));
  assert.equal(env.snaps.length, 2, 'V5\'s undo stack did get the restored transcript');
  const after = await env.Forge.snapshots.current();
  assert.equal(after.id, 'step-1', 'the restore did not become a step of its own');
});

test('snapshots mount: a refused restore is drawn as a refusal, and its undo as done', async () => {
  const env = await mountPage();
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  env.files['app.js'] = 'v2';
  env.sandbox.save();
  await tick();
  // The user's own edit after the step: the restore leaves it and says so.
  env.files['app.js'] = 'mine';
  const refused = await env.Forge.snapshots.restore('files');
  assert.equal(refused.tone, 'refused');
  assert.equal(env.files['app.js'], 'mine');
  const outcome = env.shell.walk(env.shell.body, (n) => n.attrs && n.attrs['data-snap-outcome'] !== undefined);
  assert.ok(outcome, 'the outcome is on screen');
  assert.equal(outcome.attrs['data-snap-outcome'], 'refused', 'and it is marked as a refusal');
  // A restore that is undone puts the file back, and the row says it is done.
  env.files['app.js'] = 'v2';
  const ok = await env.Forge.snapshots.restore('files');
  assert.equal(ok.tone, 'ok');
  assert.equal(env.files['app.js'], 'v1');
  const back = await env.Forge.snapshots.undo();
  assert.equal(back.tone, 'ok');
  assert.equal(env.files['app.js'], 'v2', 'the undo put back what the restore replaced');
});

for (const [code, key] of [['moved', 'snap.moved'], ['sealed', 'snap.refused.sealedBegin']]) {
  test(`snapshots mount: a step that cannot be listed because the store is ${code} is SAID on screen, not swallowed`, async () => {
    const env = await mountPage();
    const boom = async () => { throw Object.assign(new Error('x'), { code }); };
    env.db.all = boom; env.db.get = boom; env.db.put = boom;
    env.Forge.state.snaps.push({ 'app.js': 'v1' });
    env.sandbox.save();
    await tick(); await tick();
    const outcome = env.shell.walk(env.shell.body, (n) => n.attrs && n.attrs['data-snap-outcome'] !== undefined);
    assert.ok(outcome, 'something is on screen');
    assert.equal(outcome.attrs['data-snap-outcome'], 'refused');
    const lines = [];
    const w = (n) => { if (n.textContent) lines.push(n.textContent); for (const c of n.children || []) w(c); };
    w(outcome);
    assert.ok(lines.join(' ').includes(MESSAGES.ar[key]), `${key}: ${lines.join(' | ')}`);
  });
}

// One test per call site of tellFailure, each breaking ONLY the path that site watches, so a site that goes back to swallowing fails alone.
async function outcomeText(env) {
  const outcome = env.shell.walk(env.shell.body, (n) => n.attrs && n.attrs['data-snap-outcome'] !== undefined);
  const lines = [];
  const w = (n) => { if (n.textContent) lines.push(n.textContent); for (const c of n.children || []) w(c); };
  if (outcome) w(outcome);
  return { outcome, text: lines.join(' ') };
}
const boomWith = (code) => async () => { throw Object.assign(new Error('x'), { code }); };

test('snapshots mount: call site 1, begin(): a step that cannot START is said', async () => {
  const env = await mountPage();
  // The pre-step copy is what begin() records; break the one write it needs, nothing else.
  env.db.put = boomWith('sealed'); env.db.all = boomWith('sealed');
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  await tick(); await tick();
  const r = await outcomeText(env);
  assert.ok(r.outcome && r.text.includes(MESSAGES.ar['snap.refused.sealedBegin']), `begin: ${r.text}`);
});

test('snapshots mount: call site 2, end(): a step that cannot be FINISHED at save is said', async () => {
  const env = await mountPage();
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  await tick();
  assert.equal((await outcomeText(env)).outcome, null, 'nothing was said while begin worked');
  env.db.put = boomWith('moved');
  env.sandbox.save();
  await tick(); await tick();
  const r = await outcomeText(env);
  assert.ok(r.outcome && r.text.includes(MESSAGES.ar['snap.moved']), `end: ${r.text}`);
});

for (const code of ['sealed', 'moved', 'quota', undefined]) {
  test(`snapshots mount: call site 3, the refresh that reads the step back: a listing that fails is said (code ${code})`, async () => {
    const env = await mountPage();
    env.Forge.state.snaps.push({ 'app.js': 'v1' });
    env.files['app.js'] = 'v2';
    await tick();
    env.db.all = boomWith(code); // the listing only: end() records the step fine, so the refresh is the one that fails
    env.sandbox.save();
    await tick(); await tick();
    const r = await outcomeText(env);
    const want = code === 'sealed' ? 'snap.refused.sealedBegin' : code === 'moved' ? 'snap.moved' : 'snap.storeFailed';
    assert.ok(r.outcome && r.text.includes(MESSAGES.ar[want]), `refresh ${code}: ${r.text}`);
  });
}

// Every code the snapshot adapter can throw, plus ones it does not, must leave a sentence on screen at begin. A new code in idb.js fails the scan below.
const STORE_CODES = ['sealed', 'moved', 'kept', 'closed', 'reserved', 'quota', undefined, 'something-new'];
test('snapshots mount: the codes the adapter throws are all in the list this file tests', () => {
  const src = read('packages/snapshots/idb.js') + read('packages/snapshots/store.js');
  const found = new Set([...src.matchAll(/code: '([a-z-]+)'/g)].map((m) => m[1]));
  for (const c of found) assert.ok(STORE_CODES.includes(c), `${c} is thrown by the adapter but not tested for a sentence`);
});
for (const code of STORE_CODES) {
  test(`snapshots mount: a store failure with code ${String(code)} at begin leaves a sentence on screen`, async () => {
    const env = await mountPage();
    const boom = async () => { throw Object.assign(new Error('x'), code === undefined ? {} : { code }); };
    env.db.put = boom; env.db.all = boom; env.db.get = boom;
    env.Forge.state.snaps.push({ 'app.js': 'v1' });
    await tick(); await tick();
    const r = await outcomeText(env);
    assert.ok(r.outcome && r.text.length > 10, `code ${String(code)}: nothing on screen`);
    if (code === 'kept') assert.ok(r.text.includes(MESSAGES.ar['snap.kept']), `kept: ${r.text}`);
    assert.equal(r.outcome.attrs['data-snap-outcome'], 'refused');
  });
}

for (const code of ['sealed', 'moved', 'quota', undefined]) {
  test(`snapshots mount: a step that began but cannot be RECORDED at save (code ${String(code)}) is said, not left as a step that later refuses every path`, async () => {
    const env = await mountPage();
    env.Forge.state.snaps.push({ 'app.js': 'v1' });
    await tick();
    env.files['app.js'] = 'v2';
    env.db.put = async () => { throw Object.assign(new Error('x'), code === undefined ? {} : { code }); };
    env.sandbox.save();
    await tick(); await tick();
    const r = await outcomeText(env);
    const want = code === 'sealed' ? 'snap.refused.sealedBegin' : code === 'moved' ? 'snap.moved' : 'snap.storeFailed';
    assert.ok(r.outcome && r.text.includes(MESSAGES.ar[want]), `save: ${r.text}`);
  });
}

// E (P9 launcher): the page's own failure map knew sealed, moved and kept only, so `moving` and `no-store` (the switch's refusals) read as
// the generic sentence. With the persistence bundle present the page says each in its own words, and `moving` says no copy was saved.
import { stepFailureSentence } from '../../packages/persistence/fold-launcher.js';
for (const code of ['moving', 'no-store', 'sealed', 'moved', 'kept']) {
  test(`snapshots mount: a step failure with code ${code} reaches the person in its own sentence when the launcher is present`, async () => {
    const env = await mountPage({ persistence: { stepFailureSentence } });
    const boom = async () => { throw Object.assign(new Error('x'), { code }); };
    env.db.put = boom; env.db.all = boom; env.db.get = boom;
    env.Forge.state.snaps.push({ 'app.js': 'v1' });
    await tick(); await tick();
    const r = await outcomeText(env);
    assert.ok(r.outcome && r.text.includes(stepFailureSentence('ar', { code })), `${code}: ${r.text}`);
    if (code === 'moving' || code === 'no-store') assert.ok(!r.text.includes(MESSAGES.ar['snap.storeFailed']), `${code} is not the generic sentence`);
  });
}
test('snapshots mount: with a persistence bundle whose sentence function throws, the generic sentence still shows', async () => {
  const env = await mountPage({ persistence: { stepFailureSentence: () => { throw new Error('boom'); } } });
  const boom = async () => { throw Object.assign(new Error('x'), { code: 'moving' }); };
  env.db.put = boom; env.db.all = boom; env.db.get = boom;
  env.Forge.state.snaps.push({ 'app.js': 'v1' });
  await tick(); await tick();
  const r = await outcomeText(env);
  assert.ok(r.outcome && r.text.length > 10);
});

test('fold host: the Steps-move panel is mounted over the launcher the page was given, once per draw, and not at all without one', async () => {
  const mounts = [];
  const persistence = { mountFoldPanel: (i) => { mounts.push(i.launcher); return { draw: async () => {} }; } };
  const launcher = { view: async () => ({}), act: async () => ({}) };
  await mountPage({ persistence, launcher });
  assert.ok(mounts.length >= 1 && mounts.every((l) => l === launcher), `mounted with the page's launcher (${mounts.length})`);
  const none = []; await mountPage({ persistence: { mountFoldPanel: (i) => { none.push(1); return { draw: async () => {} }; } } });
  assert.equal(none.length, 0, 'no launcher given: nothing is mounted and the page is as before');
  const broken = await mountPage({ persistence: { mountFoldPanel: () => { throw new Error('boom'); } }, launcher });
  assert.ok(broken.shell, 'a panel that throws does not take the page down');
});
