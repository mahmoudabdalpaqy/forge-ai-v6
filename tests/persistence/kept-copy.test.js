// The kept-aside copy: when a saved project could not be opened, the boot copies every work key to `forge.unreadable.<key>`
// and verifies it (core/forge-persistence-boot.js). Nothing read it back, so the work was preserved and unreachable. This
// pins the reading half and the one action: show what is kept, and save it as a file. It never writes to the store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { readKeptCopy, keptCopyPayload, mountKeptCopyPanel, KEPT_PREFIX } from '../../packages/persistence/kept-copy.js';
import { SHELL_STRINGS } from '../../packages/tool-runtime/shell.js';

const bytes = (s) => Buffer.byteLength(s, 'utf8');
const KEPT = { 'forge.unreadable.forge.files': '{"a.js":"1"}', 'forge.unreadable.forge.hist': '[]', 'forge.files': 'live' };

test('it reads every kept key and leaves the live ones alone', async () => {
  const store = memoryKeyStore(KEPT);
  const got = await readKeptCopy(store);
  assert.equal(got.available, true);
  assert.deepEqual(got.keys.map((k) => k.name), ['forge.unreadable.forge.files', 'forge.unreadable.forge.hist']);
  assert.equal(got.keys[0].text, '{"a.js":"1"}');
  assert.equal(got.total, bytes('{"a.js":"1"}') + bytes('[]'));
});

test('no store, or a store that cannot list, is said rather than drawn as empty', async () => {
  assert.deepEqual(await readKeptCopy(null), { available: false, why: 'no-store', keys: [], total: 0 });
  assert.equal((await readKeptCopy({ available: false })).why, 'no-store');
  const store = memoryKeyStore(KEPT);
  store.failKeys(1);
  const got = await readKeptCopy(store);
  assert.equal(got.available, false);
  assert.equal(got.why, 'read-failed');
  store.disarm();
});

test('a key whose text cannot be read is a failure, not a shorter list', async () => {
  const store = { available: true, keys: async () => ['forge.unreadable.forge.files'], get: async () => { throw new Error('gone'); } };
  const got = await readKeptCopy(store);
  assert.equal(got.available, false);
  assert.equal(got.why, 'read-failed');
});

test('the saved file carries every kept key byte for byte, and says what it is', async () => {
  const got = await readKeptCopy(memoryKeyStore(KEPT));
  const file = JSON.parse(keptCopyPayload(got, '2026-12-07T00:00:00.000Z'));
  assert.equal(file.app, 'forge');
  assert.equal(file.kind, 'kept-copy');
  assert.equal(file.at, '2026-12-07T00:00:00.000Z');
  assert.deepEqual(file.keys, { 'forge.unreadable.forge.files': '{"a.js":"1"}', 'forge.unreadable.forge.hist': '[]' });
});

function fakeDoc() {
  const made = [];
  const doc = {
    createElement(tag) {
      const el = { tag, children: [], attrs: {}, textContent: '', hidden: false, className: '',
        setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); return c; },
        replaceChildren(...c) { this.children = c; },
        addEventListener(ev, fn) { this.on = this.on || {}; this.on[ev] = fn; },
        click() { this.clicked = true; } };
      made.push(el);
      return el;
    },
    body: { appendChild() {}, removeChild() {} },
    defaultView: { URL: { createObjectURL: () => 'blob:one', revokeObjectURL() {} }, Blob: class { constructor(parts) { this.parts = parts; } } },
  };
  return { doc, made };
}
const host = () => ({ children: [], hidden: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, replaceChildren(...c) { this.children = c; }, appendChild(c) { this.children.push(c); return c; } });

test('with nothing kept it draws nothing and shows no button', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountKeptCopyPanel({ doc, root, store: memoryKeyStore({ 'forge.files': 'live' }), lang: 'en' });
  await panel.draw();
  assert.equal(root.hidden, true);
  assert.equal(root.children.filter((c) => c.tag === 'button').length, 0);
});

test('with a kept copy it names it in the page language and offers one save', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountKeptCopyPanel({ doc, root, store: memoryKeyStore(KEPT), lang: 'en' });
  await panel.draw();
  assert.equal(root.hidden, false);
  const texts = root.children.map((c) => c.textContent);
  assert.ok(texts.includes(SHELL_STRINGS.en['shell.keptcopy.title']), 'the title is the shell string');
  const line = texts.find((t) => t.includes('2'));
  assert.ok(line && line.includes('shell.keptcopy') === false, 'the line carries the count');
  const buttons = root.children.filter((c) => c.tag === 'button');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, SHELL_STRINGS.en['shell.keptcopy.save']);
});

test('pressing save downloads the file and says so', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountKeptCopyPanel({ doc, root, store: memoryKeyStore(KEPT), lang: 'en' });
  await panel.draw();
  const button = root.children.filter((c) => c.tag === 'button')[0];
  let madeUrl = 0;
  doc.defaultView.URL.createObjectURL = () => { madeUrl += 1; return 'blob:one'; };
  await button.on.click();
  assert.equal(madeUrl, 1);
  const said = root.children.map((c) => c.textContent).join(' ');
  assert.ok(said.includes(SHELL_STRINGS.en['shell.keptcopy.saved']), 'the result line is drawn');
});

test('the store may arrive later: the panel reads it at each draw', async () => {
  const { doc } = fakeDoc();
  const root = host();
  let live = null;
  const panel = mountKeptCopyPanel({ doc, root, store: () => live, lang: 'en' });
  await panel.draw();
  assert.equal(root.hidden, true, 'nothing yet');
  live = memoryKeyStore(KEPT);
  await panel.draw();
  assert.equal(root.hidden, false, 'drawn once the store is there');
});

test('every sentence this panel can draw exists in both languages', () => {
  const keys = ['shell.keptcopy.title', 'shell.keptcopy.line', 'shell.keptcopy.save', 'shell.keptcopy.saved', 'shell.keptcopy.failed'];
  for (const lang of ['ar', 'en']) for (const k of keys) assert.equal(typeof SHELL_STRINGS[lang][k], 'string', `${lang} ${k}`);
  assert.ok(KEPT_PREFIX.endsWith('.'), 'the prefix ends at a name boundary');
});
