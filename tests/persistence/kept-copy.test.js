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
  // Two actions now: save the copy, and put it back. This store holds a live `forge.files` that differs from the kept one and no
  // app copy, so the way back is offered as well; that it is offered only when there is something to do is pinned below.
  assert.equal(buttons[0].textContent, SHELL_STRINGS.en['shell.keptcopy.save']);
  assert.equal(buttons[1].textContent, SHELL_STRINGS.en['shell.keptrestore.open']);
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

// The way back, from the panel's side: it asks, it never acts on one press, and it says what happened. The rules about writing
// live in kept-restore.js and are pinned by tests/persistence/kept-restore.test.js; what is pinned here is that the panel offers
// the action, asks before it, and draws the outcome in the page language.
const ONLY_KEPT = { 'forge.unreadable.forge.files': '{"a.js":"1"}', 'forge.unreadable.forge.hist': '[]' };
function fakeRawCopy(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(String(k), String(v)); }, removeItem: (k) => { map.delete(k); } };
}

test('with kept keys that are not in the project, the panel offers the way back beside the save', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountKeptCopyPanel({ doc, root, store: memoryKeyStore(KEPT), raw: fakeRawCopy(), lang: 'en' });
  await panel.draw();
  const buttons = root.children.filter((c) => c.tag === 'button');
  assert.deepEqual(buttons.map((b) => b.textContent), [SHELL_STRINGS.en['shell.keptcopy.save'], SHELL_STRINGS.en['shell.keptrestore.open']]);
});

test('a copy already in the project offers no way back, and says nothing extra', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const inPlace = { 'forge.unreadable.forge.files': '{"a":1}', 'forge.files': '{"a":1}' };
  const panel = mountKeptCopyPanel({ doc, root, store: memoryKeyStore(inPlace), raw: fakeRawCopy({ 'forge.files': '{"a":1}' }), lang: 'en' });
  await panel.draw();
  assert.equal(root.children.filter((c) => c.tag === 'button').length, 1, 'only the save button');
});

test('the first press only asks: it shows the numbers and writes nothing', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const store = memoryKeyStore(ONLY_KEPT);
  const raw = fakeRawCopy();
  const panel = mountKeptCopyPanel({ doc, root, store, raw, lang: 'en' });
  await panel.draw();
  const open = root.children.filter((c) => c.tag === 'button')[1];
  await open.on.click();
  const said = root.children.map((c) => c.textContent).join(' | ');
  assert.ok(said.includes(SHELL_STRINGS.en['shell.keptrestore.confirm'].replace('{n}', '2').replace('{m}', '0')), 'the confirm line carries both numbers: two keys to fill, none that differ');
  const buttons = root.children.filter((c) => c.tag === 'button');
  assert.ok(buttons.some((b) => b.textContent === SHELL_STRINGS.en['shell.keptrestore.go']));
  assert.ok(buttons.some((b) => b.textContent === SHELL_STRINGS.en['shell.keptrestore.cancel']));
  assert.equal(await store.get('forge.files'), null, 'nothing was written by asking');
  assert.equal(raw.getItem('forge.files'), null);
});

test('the second press puts the work back and says how many keys, in the page language', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const store = memoryKeyStore(ONLY_KEPT);
  const raw = fakeRawCopy();
  const panel = mountKeptCopyPanel({ doc, root, store, raw, lang: 'ar', now: () => new Date(1765000000000) });
  await panel.draw();
  await root.children.filter((c) => c.tag === 'button')[1].on.click();
  const go = root.children.filter((c) => c.tag === 'button').find((b) => b.textContent === SHELL_STRINGS.ar['shell.keptrestore.go']);
  await go.on.click();
  const said = root.children.map((c) => c.textContent).join(' | ');
  assert.ok(said.includes(SHELL_STRINGS.ar['shell.keptrestore.done'].replace('{n}', '2')), 'the result line is drawn');
  assert.equal(await store.get('forge.files'), '{"a.js":"1"}');
  assert.equal(raw.getItem('forge.hist'), '[]');
});

test('cancelling asks nothing further and writes nothing', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const store = memoryKeyStore(ONLY_KEPT);
  const panel = mountKeptCopyPanel({ doc, root, store, raw: fakeRawCopy(), lang: 'en' });
  await panel.draw();
  await root.children.filter((c) => c.tag === 'button')[1].on.click();
  const cancel = root.children.filter((c) => c.tag === 'button').find((b) => b.textContent === SHELL_STRINGS.en['shell.keptrestore.cancel']);
  await cancel.on.click();
  const buttons = root.children.filter((c) => c.tag === 'button');
  assert.equal(buttons.length, 2, 'back to save and the way back');
  assert.equal(await store.get('forge.files'), null);
});
