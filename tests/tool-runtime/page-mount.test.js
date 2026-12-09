// P7 slice 10(d): the panel is in the real page. Three things are pinned here, because each one can break silently:
//   1) the built bundle the page loads exposes BOTH globals the mount script reads, with the generated table inside;
//   2) index.html loads the bundle before the mount script, after the model port the panel shares its strings with;
//   3) the mount script puts the panel in the app's own shell - a tab button in #nav and a .tab section in <main> - draws it in
//      the page's language, and redraws when that setting changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { renderPanel } from '../../packages/tool-runtime/panel.js';
import { installToolRuntime, FLAG } from '../../packages/tool-runtime/page-wiring.js';
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { MESSAGES } from '../../packages/tool-runtime/strings.js';
import { toolLabel } from '../../packages/tool-runtime/labels.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// A document with just the surface the mount script and the panel touch: elements, attributes, children, ids, and a
// querySelector that knows the two selectors the script uses.
function shell() {
  const nodes = [];
  const mk = (tag) => {
    const n = {
      tagName: tag, attrs: {}, children: [], textContent: '', className: '', id: '', parent: null,
      appendChild(c) { c.parent = this; this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); },
      replaceChildren() { this.children = []; },
      addEventListener() {},
    };
    nodes.push(n);
    return n;
  };
  const body = mk('body');
  const nav = mk('nav');
  nav.setAttribute('id', 'nav');
  const chatBtn = mk('button');
  chatBtn.setAttribute('data-t', 'chat');
  chatBtn.textContent = 'Chat';
  nav.appendChild(chatBtn);
  body.appendChild(nav);
  const main = mk('main');
  const chatTab = mk('section');
  chatTab.className = 'tab on';
  chatTab.setAttribute('id', 't-chat');
  main.appendChild(chatTab);
  body.appendChild(main);

  const walk = (n, fn) => { if (fn(n)) return n; for (const c of n.children) { const f = walk(c, fn); if (f) return f; } return null; };
  const doc = {
    readyState: 'complete',
    body,
    createElement: mk,
    addEventListener() {},
    getElementById: (id) => walk(body, (n) => n.id === id),
    querySelector: (sel) => {
      if (sel === 'main') return walk(body, (n) => n.tagName === 'main');
      if (sel === '#nav button[data-forge-tools-tab]') return walk(body, (n) => n.tagName === 'button' && n.attrs['data-forge-tools-tab'] !== undefined);
      return null;
    },
  };
  return { doc, body, nav, main, walk };
}

function mountIn(env) {
  const listeners = [];
  const store = {
    map: env.lang ? { 'forge.ui.lang': env.lang } : {},
    getItem(k) { return k in this.map ? this.map[k] : null; },
    setItem(k, v) { this.map[k] = String(v); },
    removeItem(k) { delete this.map[k]; },
  };
  const Forge = { tools: { run: () => ({ ok: true }), configure() {} } };
  const sandbox = {
    Forge,
    ForgeToolRuntime: { installToolRuntime, renderPanel, TOOL_RECORDS, FLAG },
    ForgeToolStrings: { readLang: (s) => { const v = s && s.getItem('forge.ui.lang'); return v === 'en' || v === 'ar' ? v : 'ar'; }, t: (lang, key, params) => MESSAGES[lang][key].replace(/\{(\w+)\}/g, (w, n) => String((params || {})[n] ?? w)) },
    document: env.doc,
    localStorage: store,
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    console,
  };
  if (env.fetch !== false) sandbox.fetch = () => Promise.resolve({ ok: false, status: 599 });
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('core/forge-tools-ui.js'), sandbox);
  return { sandbox, Forge, store, listeners };
}

test('the built bundle the page loads exposes both globals, with the generated table inside', () => {
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(read('core/forge-v6-tools.bundle.js'), ctx);
  assert.equal(typeof ctx.ForgeToolStrings, 'object', 'window.ForgeToolStrings');
  assert.equal(typeof ctx.ForgeToolStrings.t, 'function');
  assert.equal(typeof ctx.ForgeToolStrings.readLang, 'function');
  assert.equal(ctx.ForgeToolStrings.LANG_KEY, 'forge.ui.lang');
  assert.equal(typeof ctx.ForgeToolRuntime, 'object', 'window.ForgeToolRuntime');
  assert.equal(typeof ctx.ForgeToolRuntime.renderPanel, 'function');
  assert.equal(typeof ctx.ForgeToolRuntime.installToolRuntime, 'function');
  assert.ok(Object.isFrozen(ctx.ForgeToolRuntime));
  // The panel draws this table; a bundle built before the table was exposed draws an empty panel and says "0 of 0".
  assert.equal(Array.isArray(ctx.ForgeToolRuntime.TOOL_RECORDS), true, 'the records travel with the runtime global');
  assert.equal(ctx.ForgeToolRuntime.TOOL_RECORDS.length, TOOL_RECORDS.length);
  assert.equal(ctx.ForgeToolRuntime.TOOL_RECORDS.length > 0, true);
  // The fix loop's lines travel with the same bundle: the counter exists in the code the page actually loads, in both
  // languages, and the sentence for a budget stop is not the sentence for a pass.
  assert.equal(typeof ctx.ForgeFixLoop, 'object', 'window.ForgeFixLoop');
  assert.equal(typeof ctx.ForgeFixLoop.fixLoopLines, 'function');
  assert.equal(typeof ctx.ForgeFixLoop.fixLoopText, 'function');
  const budget = { attempts: [{ attempt: 1, written: ['a.js'] }], stopped: 'budget', reason: 'time', maxAttempts: 3, final: { state: 'fail', failures: [{ id: 't1' }] } };
  const en = ctx.ForgeFixLoop.fixLoopLines(budget, 'en');
  const ar = ctx.ForgeFixLoop.fixLoopLines(budget, 'ar');
  assert.equal(en[0], 'Attempt 1 of 3');
  assert.notEqual(en[1], ar[1], 'the stop sentence is translated');
  assert.equal(en[1], ctx.ForgeToolStrings.t('en', 'fixloop.stopped.budget', { max: 3 }));
});

test('index.html loads the bundle before the mount script, both after the model port', () => {
  const html = read('index.html');
  const at = (src) => html.indexOf(`src="${src}"`);
  assert.ok(at('core/forge-v6-tools.bundle.js') > -1, 'the bundle is in the page');
  assert.ok(at('core/forge-tools-ui.js') > -1, 'the mount script is in the page');
  assert.ok(at('core/forge-model-port.js') > -1);
  assert.ok(at('core/forge-v6-tools.bundle.js') > at('core/forge-model-port.js'), 'the bundle follows the port it feeds strings to');
  assert.ok(at('core/forge-tools-ui.js') > at('core/forge-v6-tools.bundle.js'), 'the mount script reads the bundle, so it comes second');
});

test('the panel mounts into the app shell as its own tab, in Arabic by default', () => {
  const s = shell();
  mountIn({ doc: s.doc });
  const section = s.walk(s.body, (n) => n.id === 't-tools');
  assert.ok(section, 'a #t-tools section exists');
  assert.equal(section.className, 'tab', 'it is a tab, so the app shows it when the tab is picked');
  assert.equal(section.parent.tagName, 'main', 'it lives in <main> with the other tabs');
  const panel = s.walk(section, (n) => n.id === 'forge-tools-panel');
  assert.ok(panel, 'the panel is inside the tab');
  const btn = s.walk(s.nav, (n) => n.tagName === 'button' && n.attrs['data-t'] === 'tools');
  assert.ok(btn, 'a nav button opens it');
  assert.equal(btn.textContent, MESSAGES.ar['panel.tab'], 'the button is named from the string table');
  assert.equal(panel.attrs.dir, 'rtl');
  assert.equal(panel.attrs.lang, 'ar');
  // The runtime installs by default now, so the panel reads its state from it rather than from a flag that never turned on.
  assert.equal(panel.attrs['data-forge-tools-installed'], '1', 'the runtime installed with no stored choice');
  const drawn = [];
  const walk = (n) => { if (n.textContent) drawn.push(n.textContent); for (const c of n.children) walk(c); };
  walk(panel);
  const flat = drawn.join(' | ');
  assert.match(flat, new RegExp(MESSAGES.ar['panel.title']));
  assert.match(flat, /أداة مفعّلة/, 'the count line is drawn');
  // Register pass: the row is named by its Arabic label, and the Latin id stays on the row as an attribute.
  const firstLabel = toolLabel(TOOL_RECORDS[0].id, 'ar');
  assert.match(flat, new RegExp(firstLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the records are drawn by their Arabic label');
  assert.ok(s.walk(panel, (n) => n.attrs && n.attrs['data-tool-id'] === TOOL_RECORDS[0].id), 'the Latin id stays on the row');
});

test('the page language decides the panel and the tab label, and a change of it redraws', () => {
  const s = shell();
  const mounted = mountIn({ doc: s.doc, lang: 'en' });
  const panel = s.walk(s.body, (n) => n.id === 'forge-tools-panel');
  const btn = s.walk(s.nav, (n) => n.tagName === 'button' && n.attrs['data-t'] === 'tools');
  assert.equal(panel.attrs.dir, 'ltr');
  assert.equal(panel.attrs.lang, 'en');
  assert.equal(btn.textContent, MESSAGES.en['panel.tab']);
  // The setting changes the way the model port's does: a storage event on the same key.
  mounted.store.map['forge.ui.lang'] = 'ar';
  const listener = mounted.listeners.find((l) => l.type === 'storage');
  assert.ok(listener, 'the mount script listens for the language setting');
  listener.fn({ key: 'forge.ui.lang' });
  assert.equal(panel.attrs.dir, 'rtl', 'the redraw followed the setting');
  assert.equal(btn.textContent, MESSAGES.ar['panel.tab'], 'the tab label followed too');
  // An unrelated key does not redraw; only the language setting does.
  mounted.store.map['forge.ui.lang'] = 'en';
  listener.fn({ key: 'forge.something.else' });
  assert.equal(panel.attrs.dir, 'rtl', 'an unrelated storage key leaves the panel alone');
});

test('with the flag on the mount installs the runtime once and says so on the panel', () => {
  const s = shell();
  const mounted = mountIn({ doc: s.doc });
  mounted.store.map[FLAG] = 'on';
  const info = mounted.Forge.toolPanel.mount();
  assert.equal(info.installed, true, 'the flag installs the runtime');
  assert.equal(mounted.Forge.toolRuntime.installed, true);
  const panel = s.walk(s.body, (n) => n.id === 'forge-tools-panel');
  assert.equal(panel.attrs['data-forge-tools-installed'], '1');
  // A second mount must not stack a second guard or draw a second panel.
  const again = mounted.Forge.toolPanel.mount();
  assert.equal(again.panel, panel, 'the same panel element is redrawn');
  const again2 = mounted.sandbox.ForgeToolRuntime.installToolRuntime({ Forge: mounted.Forge, records: TOOL_RECORDS, fetchImpl: () => Promise.resolve({ ok: false, status: 599 }) });
  assert.equal(again2, mounted.Forge.toolRuntime, 'installing twice returns the one runtime');
});

test('a page that cannot be drawn into still loads: the mount never throws into the app startup', () => {
  // The shared test fixture builds a document with no getElementById, and a core script that throws at load breaks the page
  // it is loaded into - this is exactly what the security tests caught. The automatic mount must swallow a draw failure.
  const s = shell();
  s.doc.getElementById = () => { throw new Error('a hostile document'); };
  assert.doesNotThrow(() => mountIn({ doc: s.doc }), 'loading the script on a page that cannot be drawn into');
  assert.equal(s.walk(s.body, (n) => n.id === 'forge-tools-panel'), null, 'nothing was drawn, and nothing was thrown');
});

test('a page with no app shell still gets the panel, and a page with no bundle gets a clear reason', () => {
  // No #nav and no <main>: the panel goes on the body rather than throwing.
  const bare = {
    readyState: 'complete',
    body: { children: [], appendChild(c) { this.children.push(c); return c; } },
    createElement: (tag) => ({ tagName: tag, attrs: {}, children: [], textContent: '', id: '', appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }, replaceChildren() { this.children = []; }, addEventListener() {} }),
    addEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
  };
  mountIn({ doc: bare });
  assert.equal(bare.body.children.length, 1, 'one panel, on the body');
  assert.equal(bare.body.children[0].id, 'forge-tools-panel');
  // Without the bundle there is nothing to draw, and the mount says why instead of drawing a half panel.
  const s = shell();
  const sandbox = { Forge: { tools: {} }, document: s.doc, localStorage: { getItem: () => null }, console };
  vm.createContext(sandbox);
  vm.runInContext(read('core/forge-tools-ui.js'), sandbox);
  const res = sandbox.Forge.toolPanel.mount();
  assert.equal(res.mounted, false);
  assert.match(res.reason, /bundle is not loaded/);
});
