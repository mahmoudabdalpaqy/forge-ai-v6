// P7 post-10, idea 2, slice 3: the fix loop on the page. The real bundle and the real mount script run in a sandbox that has the
// app's own globals (a project map, a check, the file-block reader, a model port, an undo stack), and three things are pinned:
//   the loop is exposed only with every piece present, it offers only after a FAILED check, and nothing runs until the button
//   the panel drew is pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** A document with the surface the mount script and the panel touch, and buttons that remember their listeners. */
function shell() {
  const mk = (tag) => {
    const n = {
      tagName: tag, attrs: {}, children: [], textContent: '', className: '', id: '', listeners: {},
      appendChild(c) { this.children.push(c); c.parent = this; return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
      replaceChildren() { this.children = []; },
      addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      click() { for (const fn of this.listeners.click || []) fn(); },
    };
    return n;
  };
  const body = mk('body');
  const nav = mk('nav');
  const main = mk('main');
  const doc = {
    body,
    readyState: 'complete',
    createElement: mk,
    getElementById(id) {
      const walk = (n) => { if (!n) return null; if (n.id === id) return n; for (const c of n.children || []) { const f = walk(c); if (f) return f; } return null; };
      return walk(body) || walk(nav) || walk(main);
    },
    querySelector(sel) { return sel === 'main' ? main : null; },
    addEventListener() {},
  };
  const text = (n) => `${n.textContent || ''}${(n.children || []).map(text).join(' ')}`;
  const buttons = () => {
    const out = [];
    const walk = (n) => { if (!n) return; if (n.tagName === 'button') out.push(n); for (const c of n.children || []) walk(c); };
    walk(body);
    return out;
  };
  return { doc, body, nav, main, text: () => text(body), buttons };
}

/**
 * The page, with the app's own globals. `opts.missing` drops one piece to prove the loop says so instead of offering.
 */
function mountPage(opts) {
  const o = opts || {};
  const env = shell();
  const state = {
    files: { 'index.html': '<html><body></body></html>', 'app.js': 'let a = 1;' },
    snaps: [],
    checks: 0,
    modelCalls: 0,
    checkAnswer: o.checkAnswer || (() => []),
    modelAnswer: o.modelAnswer || (() => ({ state: 'served', content: '```file:app.js\nlet a = 2;\n```' })),
    writes: [],
  };
  const ls = { 'forge.toolruntime.enforce': 'on' };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: o.setInterval || setInterval,
    clearInterval: o.clearInterval || clearInterval,
    URL,
    TextEncoder,
    AbortController,
    document: env.doc,
    localStorage: { getItem: (k) => (k in ls ? ls[k] : null), setItem: (k, v) => { ls[k] = String(v); }, removeItem: (k) => { delete ls[k]; } },
    fetch: async () => ({ ok: false, status: 599 }),
    addEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const Forge = { tools: { run: (id, args) => { state.writes.push({ id, args }); state.files[args.path] = args.content; return { ok: true }; }, configure() {} } };
  Forge.state = { getFiles: () => state.files, snaps: state.snaps };
  Forge.events = { emit() {} };
  sandbox.Forge = Forge;
  sandbox.save = () => {};
  sandbox.render = () => {};
  if (!o.missing || o.missing !== 'runCheck') {
    sandbox.runCheck = async () => { state.checks += 1; return state.checkAnswer(state.checks); };
  }
  if (!o.missing || o.missing !== 'parseFiles') {
    sandbox.parseFiles = (text) => {
      const out = [];
      const re = /```file:([^\n`]+)\n([\s\S]*?)\n```/g;
      let m;
      while ((m = re.exec(text))) out.push({ path: m[1].trim(), content: m[2] });
      return out;
    };
  }
  if (!o.missing || o.missing !== 'modelInvoke') {
    Forge.modelInvoke = async () => { state.modelCalls += 1; return state.modelAnswer(); };
  }
  // This file is about the fix loop, not approval: the profile is set to full-auto so the loop's write is allowed and the thing
  // under test (the loop and its button) is what answers. The approval wiring has its own file.
  sandbox.localStorage.setItem('forge.approval.preset', 'full-auto');
  vm.createContext(sandbox);
  vm.runInContext(read('core/forge-v6-tools.bundle.js'), sandbox, { filename: 'bundle' });
  vm.runInContext(read('core/forge-tools-ui.js'), sandbox, { filename: 'mount' });
  return { env, sandbox, Forge, state };
}

test('the page mount exposes Forge.fixLoop only with every piece present, and says why when one is missing', () => {
  const full = mountPage();
  assert.equal(typeof full.Forge.fixLoop, 'object');
  assert.equal(full.Forge.fixLoop.installed, true, JSON.stringify(full.Forge.fixLoop.missing));

  const noCheck = mountPage({ missing: 'runCheck' });
  assert.equal(noCheck.Forge.fixLoop.installed, false);
  assert.equal(noCheck.Forge.fixLoop.missing.some((m) => /check/.test(m)), true, JSON.stringify(noCheck.Forge.fixLoop.missing));
  assert.equal(noCheck.Forge.fixLoop.offer(), null, 'a loop that cannot run offers nothing');
});

// A page that loads before the model port and the tool runtime exist must not keep saying the loop is unavailable forever: the
// pieces arrive later (a provider is set, a build installs the runtime), and the flag a UI reads has to follow them. A snapshot
// of the world taken at init answers about a world that no longer exists.
test('installed follows the pieces as they arrive, without a reload', () => {
  const late = mountPage({ missing: 'modelInvoke' });
  assert.equal(late.Forge.fixLoop.installed, false, 'the model port is not there yet');
  assert.equal(late.Forge.fixLoop.missing.some((m) => /model port/.test(m)), true, JSON.stringify(late.Forge.fixLoop.missing));

  late.Forge.modelInvoke = async () => ({ state: 'served', content: '' });

  // Compared by length: the list is built inside the page's own realm, so a deepStrictEqual against an outer array would fail on
  // the prototype rather than on the contents.
  assert.equal(late.Forge.fixLoop.missing.length, 0, JSON.stringify(late.Forge.fixLoop.missing));
  assert.equal(late.Forge.fixLoop.installed, true, 'the port arrived, so the loop is usable now');
});

test('the page mount never runs the loop on its own', async () => {
  const { Forge, state } = mountPage({ checkAnswer: () => ['ERROR boom'] });
  // Mounting drew the panel; give the microtask queue a turn, then look at what the page did by itself.
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(state.checks, 0, 'no check ran at mount');
  assert.equal(state.modelCalls, 0, 'no model call at mount');
  assert.equal(state.writes.length, 0, 'no write at mount');
  assert.equal(state.snaps.length, 0, 'no snapshot at mount');
  assert.equal(Forge.fixLoop.last(), null);
});

test('the page mount offers the fix only after a failed check, and a pass offers nothing', async () => {
  const pass = mountPage({ checkAnswer: () => [] });
  const passedAnswer = await pass.sandbox.runCheck(pass.state.files);
  assert.deepEqual(passedAnswer, [], 'the app gets its own answer back untouched');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(pass.Forge.fixLoop.offer(), null, 'a pass offers nothing');
  assert.equal(pass.env.text().includes(pass.sandbox.ForgeToolStrings.t('ar', 'fixloop.offer')), false, 'no question is drawn');

  const fail = mountPage({ checkAnswer: () => ['ERROR app.js failed'] });
  const failedAnswer = await fail.sandbox.runCheck(fail.state.files);
  assert.deepEqual(failedAnswer, ['ERROR app.js failed'], 'the answer is not changed by watching it');
  await new Promise((r) => setTimeout(r, 5));
  const lang = fail.sandbox.ForgeToolStrings.readLang(fail.sandbox.localStorage);
  assert.equal(fail.Forge.fixLoop.offer(), fail.sandbox.ForgeToolStrings.t(lang, 'fixloop.offer', { max: 3 }));
  assert.ok(fail.env.text().includes(fail.sandbox.ForgeToolStrings.t(lang, 'fixloop.offer', { max: 3 })), 'the question is drawn in the panel');
  assert.equal(fail.state.modelCalls, 0, 'the offer itself started nothing');
  assert.equal(fail.state.writes.length, 0);
});

test('the page mount runs the loop when the button is pressed, and the panel then shows the run', async () => {
  const { env, sandbox, Forge, state } = mountPage({
    // First check (the app's own) fails; the loop's first attempt fails again; the second passes.
    checkAnswer: (n) => (n <= 2 ? ['ERROR app.js failed'] : []),
  });
  await sandbox.runCheck(state.files);
  await new Promise((r) => setTimeout(r, 5));
  const lang = sandbox.ForgeToolStrings.readLang(sandbox.localStorage);
  const button = env.buttons().find((b) => b.textContent === sandbox.ForgeToolStrings.t(lang, 'fixloop.offerAction'));
  assert.ok(button, 'the panel drew the button');
  assert.equal(state.modelCalls, 0, 'nothing ran before the press');

  button.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(state.modelCalls, 1, 'one press is one attempt');
  assert.equal(state.snaps.length, 1, 'one snapshot for the run');
  assert.equal(state.files['app.js'], 'let a = 2;', 'the patch landed in the project map the check reads');
  const out = Forge.fixLoop.last();
  assert.ok(out && out.started, 'the run happened');
  assert.equal(out.result.stopped, 'pass');
  const drawn = env.text();
  assert.ok(drawn.includes(sandbox.ForgeToolStrings.t(lang, 'fixloop.stopped.pass')), 'the panel shows why it stopped');
});

test('the page mount says why when a piece is missing instead of offering', async () => {
  const { Forge, sandbox } = mountPage({ missing: 'modelInvoke' });
  assert.equal(Forge.fixLoop.installed, false);
  const out = await Forge.fixLoop.run();
  assert.equal(out.started, false);
  assert.match(out.why, /model port/);
  assert.equal(sandbox.Forge.fixLoop.offer(), null);
});

// A person pressing "fix it" must not stare at an unchanged panel for the two minutes a model call can take: that reads as a
// hang, and this app's owner has said so. The panel says which attempt is running and what it is doing, and the line goes the
// moment the run stops - a screen that keeps saying work is happening after it stopped is the worse failure of the two.
test('the panel says which attempt is running while the model is being asked, and stops saying it when the run stops', async () => {
  let release = null;
  const pending = new Promise((r) => { release = r; });
  const { env, sandbox, Forge, state } = mountPage({
    checkAnswer: (n) => (n <= 2 ? ['ERROR app.js failed'] : []),
    modelAnswer: () => pending,
  });
  await sandbox.runCheck(state.files);
  await new Promise((r) => setTimeout(r, 5));
  const lang = sandbox.ForgeToolStrings.readLang(sandbox.localStorage);
  const say = (k, p) => sandbox.ForgeToolStrings.t(lang, k, p);
  const run = Forge.fixLoop.run();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(env.text().includes(say('fixloop.progress.propose', { n: 1, max: 3 })), 'the panel says what it is doing while the model is being asked');
  release({ state: 'served', content: '```file:app.js\nlet a = 2;\n```' });
  await run;
  await new Promise((r) => setTimeout(r, 5));
  const after = env.text();
  assert.equal(after.includes(say('fixloop.progress.propose', { n: 1, max: 3 })), false, 'the line is gone once the run stopped');
  assert.ok(after.includes(say('fixloop.stopped.pass')), 'and what is left is the run\'s own result');
});

// The live line means the panel is redrawn mid-run, and a redraw during a run used to show the offer again. A second press must
// not become a second run: one press, one check, one model call, one snapshot.
test('a second press while a run is in flight does not start a second run', async () => {
  let release = null;
  const pending = new Promise((r) => { release = r; });
  const { env, sandbox, Forge, state } = mountPage({
    checkAnswer: (n) => (n <= 2 ? ['ERROR app.js failed'] : []),
    modelAnswer: () => pending,
  });
  await sandbox.runCheck(state.files);
  await new Promise((r) => setTimeout(r, 5));
  const lang = sandbox.ForgeToolStrings.readLang(sandbox.localStorage);
  const label = sandbox.ForgeToolStrings.t(lang, 'fixloop.offerAction');
  const button = env.buttons().find((b) => b.textContent === label);
  assert.ok(button, 'the panel drew the button');
  button.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(env.buttons().some((b) => b.textContent === label), false, 'no second offer is drawn while a run is in flight');
  button.click();
  await new Promise((r) => setTimeout(r, 10));
  release({ state: 'served', content: '```file:app.js\nlet a = 2;\n```' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(state.modelCalls, 1, 'one press is one run, and the second press is the same run');
  assert.equal(state.snaps.length, 1, 'and one snapshot');
});

// A slow local model answers in minutes. A line that says what is happening but never moves is only half the fix: the person
// waiting also needs to see that time is passing, and the ticking has to stop with the run.
test('the waiting line keeps moving while the model is still working, and the tick stops with the run', async () => {
  let release = null;
  const pending = new Promise((r) => { release = r; });
  const ticks = [];
  const cleared = [];
  const { env, sandbox, Forge, state } = mountPage({
    checkAnswer: (n) => (n <= 2 ? ['ERROR app.js failed'] : []),
    modelAnswer: () => pending,
    setInterval: (fn, ms) => { ticks.push({ fn, ms }); return ticks.length; },
    clearInterval: (id) => { cleared.push(id); },
  });
  await sandbox.runCheck(state.files);
  await new Promise((r) => setTimeout(r, 5));
  const run = Forge.fixLoop.run();
  await new Promise((r) => setTimeout(r, 20));
  const liveNode = () => {
    const walk = (n) => { if (!n) return null; if (n.attrs && n.attrs['data-forge-fixloop-live']) return n; for (const c of n.children || []) { const f = walk(c); if (f) return f; } return null; };
    return walk(env.body);
  };
  assert.ok(liveNode(), 'the panel drew a live line');
  const before = liveNode().textContent;
  assert.ok(ticks.length >= 2, 'the check step and the propose step each started a ticking line');
  assert.equal(cleared.length, ticks.length - 1, 'each new step stopped the tick the last one started: one live tick, never a pile');
  const live = ticks[ticks.length - 1];
  assert.ok(live.ms >= 5000, 'the tick is slow enough to be a wait, not an animation');
  live.fn();
  const after = liveNode().textContent;
  assert.ok(after.startsWith(before), 'it still says what the work is');
  assert.ok(after.length > before.length, 'and it now also says how long it has been going');
  release({ state: 'served', content: '```file:app.js\nlet a = 2;\n```' });
  await run;
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(cleared.length, ticks.length, 'every tick is cleared when the run stops, so nothing keeps ticking at a finished run');
});
