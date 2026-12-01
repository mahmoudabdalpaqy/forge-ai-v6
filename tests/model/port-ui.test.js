// P7 slice 9c r3: the badge and the notice are drawn by core/forge-model-port.js itself, on the page's own document, only
// when the flag is on. No V5 file is touched: the test supplies a fake document and asserts exactly what would appear.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createGateway } from '../../packages/model/gateway.js';
import { createBrowserTransport } from '../../packages/model/transport.js';
import { createFallback, readMode } from '../../packages/model/fallback.js';
import { createOnlineTransport } from '../../packages/model/online-transport.js';
import { createGeminiAdapter } from '../../packages/model/online-adapters.js';
import { buildFallbackNotice, badgeLabel } from '../../packages/model/notice.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const KEY = 'test-key-ui';
const realBundle = { createGateway, createBrowserTransport, readMode, createFallback, createOnlineTransport, createGeminiAdapter, buildFallbackNotice, badgeLabel };

function fakeDocument() {
  const body = {
    children: [],
    appendChild(el) { this.children.push(el); el.parentNode = this; },
    removeChild(el) { this.children = this.children.filter((c) => c !== el); },
  };
  return {
    body,
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(),
        children: [],
        style: { cssText: '' },
        attrs: {},
        textContent: '',
        parentNode: null,
        setAttribute(k, v) { this.attrs[k] = String(v); },
        appendChild(el) { this.children.push(el); el.parentNode = this; },
        remove() { if (this.parentNode) this.parentNode.removeChild(this); },
        // A phone-width notice wraps to ~236px; the number is what the layout would measure, and the test asserts the
        // OUTCOME (the badge clears it), not a constant.
        getBoundingClientRect() { return { top: 452, bottom: 688, height: 236, width: 356 }; },
      };
    },
  };
}

const okFetch = async (url) => {
  if (String(url).includes('127.0.0.1')) throw new TypeError('fetch failed');
  return { ok: true, status: 200, text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], modelVersion: 'gemini-2.0-flash' }) };
};
const failFetch = async (url) => {
  if (String(url).includes('127.0.0.1')) throw new TypeError('fetch failed');
  return { ok: false, status: 500, text: async () => '{}' };
};

function load(values, { withDocument = true, fetchImpl = okFetch } = {}) {
  const events = [];
  const Forge = { events: { emit: (name, payload) => events.push({ name, payload }) } };
  const sandbox = {
    Forge,
    ForgeV6Model: realBundle,
    localStorage: { getItem: (k) => (k in values ? values[k] : null), setItem: () => {}, removeItem: () => {} },
    fetch: fetchImpl,
    console,
  };
  if (withDocument) sandbox.document = fakeDocument();
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  return { Forge, events, document: sandbox.document };
}

test('port ui: a served online answer draws the badge, and the notice once per session', async () => {
  const { Forge, document: doc } = load({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY });
  await Forge.modelInvoke({ intent: 'do the thing' });
  const badge = doc.body.children.find((c) => c.id === 'forge-model-badge');
  assert.ok(badge, 'the badge element exists');
  assert.equal(badge.textContent, 'answered online - gemini/gemini-2.0-flash');
  const notice = doc.body.children.find((c) => c.id === 'forge-model-notice');
  assert.ok(notice, 'the notice element exists');
  assert.match(notice.textContent, /The local model could not be used/);
  assert.match(notice.textContent, /free tier/);
  assert.ok(notice.children.some((c) => c.attrs['data-forge-model-notice-close'] === '1'), 'the notice can be dismissed');

  await Forge.modelInvoke({ intent: 'and again' });
  assert.equal(doc.body.children.filter((c) => c.id === 'forge-model-notice').length, 1, 'one notice element, not two');
  assert.equal(doc.body.children.filter((c) => c.id === 'forge-model-badge').length, 1, 'one badge element, updated in place');
});

test('port ui: a failed online attempt draws nothing, and local-only draws nothing at all', async () => {
  const failed = load({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY }, { fetchImpl: failFetch });
  await failed.Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(failed.document.body.children.length, 0, 'a failed online attempt draws nothing');
  assert.ok(failed.events.some((e) => e.name === 'model:online-failed'), 'but the page is told it failed');

  const localOnly = load({ 'forge.model.enforce': 'on', 'forge.model.onlineKey': KEY });
  await localOnly.Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(localOnly.document.body.children.length, 0, 'local-only draws nothing');
});

test('port ui: with no document at all (a worker or a test), the port still answers and draws nothing', async () => {
  const { Forge, events } = load({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY }, { withDocument: false });
  const r = await Forge.modelInvoke({ intent: 'do the thing' });
  assert.equal(r.state, 'served');
  assert.ok(events.some((e) => e.name === 'model:served-online'));
});

test('port ui: the badge sits above the notice, and the notice carries a labelled close button', async () => {
  const { Forge, document: doc } = load({ 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY });
  await Forge.modelInvoke({ intent: 'do the thing' });
  const badge = doc.body.children.find((c) => c.id === 'forge-model-badge');
  const notice = doc.body.children.find((c) => c.id === 'forge-model-notice');
  // The outcome, not a constant: in a 700px viewport the badge's bottom edge must sit at or above the notice's top edge
  // (the notice occupies y 452..688 at phone width, which is where the fixed 96px offset put the badge inside it).
  const viewport = 700;
  const noticeTop = 452;
  const badgeBottomPx = Number(String(badge.style.bottom).replace('px', ''));
  const badgeBottomEdge = viewport - badgeBottomPx;
  assert.ok(badgeBottomEdge <= noticeTop, 'the badge clears the notice (badge bottom edge ' + badgeBottomEdge + ' <= notice top ' + noticeTop + ')');
  assert.match(badge.style.cssText, /z-index:2147483001/, 'and it is painted above the notice, not under it');
  assert.equal(badge.style.bottom, '248px', 'the offset is the measured notice height (236) plus 12');
  assert.equal(badge.attrs.role, 'status');
  assert.equal(badge.attrs['aria-live'], 'polite');
  assert.equal(notice.attrs.role, 'status');
  const close = notice.children.find((c) => c.attrs['data-forge-model-notice-close'] === '1');
  assert.ok(close, 'the close button exists');
  assert.equal(close.attrs['aria-label'], 'Dismiss the online-fallback notice', 'the button has a real label, not just a glyph');

  // Dismissing puts the badge back at the bottom and leaves it alone after that.
  close.onclick();
  assert.equal(doc.body.children.includes(notice), false, 'the notice is gone');
  assert.equal(badge.style.bottom, '12px', 'and the badge returns to the bottom');
});

test('port ui: turning the flag off removes both elements, so no stale "answered online" claim is left behind', async () => {
  const values = { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': KEY };
  const { Forge, document: doc } = load(values);
  await Forge.modelInvoke({ intent: 'do the thing' });
  assert.ok(doc.body.children.some((c) => c.id === 'forge-model-badge'), 'the badge is there while the flag is on');
  values['forge.model.enforce'] = 'off';
  Forge.modelPort.install();
  assert.equal(doc.body.children.length, 0, 'both elements are removed when the port is turned off');
  assert.equal(Forge.modelPort.status().installed, false);
  assert.equal(Forge.modelInvoke, undefined);
});
