// tests/persistence/fold-panel.test.js - the Steps-move panel's own contract, over a fake document.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountFoldPanel } from '../../packages/persistence/fold-panel.js';

/** The smallest document the panel draws into. */
function fakeDoc() {
  const make = (tag) => ({
    tag, className: '', textContent: '', attrs: {}, listeners: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    addEventListener(ev, fn) { this.listeners[ev] = fn; },
    appendChild(c) { this.children.push(c); return c; },
    replaceChildren(...ns) { this.children = ns; },
  });
  const root = make('div');
  return { doc: { createElement: make }, root };
}

test('draws are ordered: a slower earlier draw never overwrites a newer one', async () => {
  // The reviewer reproduced this on the real page: first draw gets a slow view (state 1, OLD-TRUTH), a second draw 50ms
  // later gets a fast view (state 7, NEW-TRUTH), and the host ended showing OLD-TRUTH with data-state 1 - a stale sentence
  // and a stale start button. Reachable at boot (the mount draw and the redraw after open() both run) and on the click path.
  const views = [];
  let call = 0;
  const launcher = {
    view: () => new Promise((resolve) => {
      const mine = ++call;
      views.push(mine);
      const delay = mine === 1 ? 50 : 0; // the FIRST view is the slow one
      setTimeout(() => resolve(mine === 1
        ? { state: 1, sentence: 'OLD-TRUTH', actions: ['start'], labels: { start: 'start it' } }
        : { state: 7, sentence: 'NEW-TRUTH', actions: [], labels: {} }), delay);
    }),
    act: async () => ({ ok: false }),
  };
  const { doc, root } = fakeDoc();
  const panel = mountFoldPanel({ doc, root, launcher, lang: 'en' });
  const first = panel.draw();
  await new Promise((r) => setTimeout(r, 10)); // the second draw starts while the first view is still pending
  const second = panel.draw();
  await Promise.all([first, second]);
  const text = root.children.map((c) => c.textContent).join(' | ');
  assert.equal(root.getAttribute('data-state'), '7', `newest draw wins the attribute: ${text}`);
  assert.ok(text.includes('NEW-TRUTH') && !text.includes('OLD-TRUTH'), `newest draw wins the DOM: ${text}`);
  assert.equal(root.children.some((c) => c.tag === 'button'), false, 'no stale start button survives');
});
