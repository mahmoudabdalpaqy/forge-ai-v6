// The place an ask lands. The guarded run path holds a call and hands back an id; this surface is what turns that hold into a
// sentence a person can answer. The rules pinned here are the ones that make the approval floor honest: nothing is drawn when
// nothing is held, an answer goes through the runtime's own one-shot resolve, and a failure is said rather than swallowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingLines, mountPendingSurface } from '../../packages/approvals/pending-surface.js';
import { SHELL_STRINGS } from '../../packages/tool-runtime/shell.js';

const HELD = [
  { id: 'pending-1', at: 1, toolId: 'fs.write', why: 'ask-all', preset: 'ask-all', args: { path: 'lib/a.js', text: 'x' } },
  { id: 'pending-2', at: 2, toolId: 'pc.exec', why: 'helper-asks', preset: 'ask-all', args: { cmd: 'npm test' } },
];

function fakeRuntime(held = HELD, answers = {}) {
  const calls = [];
  let list = held.slice();
  return {
    calls,
    pending: () => list.slice(),
    recordFor: (id) => ({ id, title: id === 'fs.write' ? 'Write a file' : 'Run a command' }),
    resolvePending: async (id, action) => {
      calls.push([id, action]);
      list = list.filter((e) => e.id !== id);
      const answer = answers[id] || {};
      if (answer.fail) return { ok: false, code: 'E_PENDING_FAILED' };
      return { ok: true, granted: action === 'grant', toolId: id };
    },
  };
}

function fakeDoc() {
  const made = [];
  const doc = {
    createElement(tag) {
      const el = {
        tag, children: [], attrs: {}, textContent: '', className: '', hidden: false, type: '',
        setAttribute(k, v) { this.attrs[k] = v; },
        appendChild(c) { this.children.push(c); return c; },
        replaceChildren(...c) { this.children = c; },
        addEventListener(ev, fn) { this.on = this.on || {}; this.on[ev] = fn; },
      };
      made.push(el);
      return el;
    },
    defaultView: {},
  };
  return { doc, made };
}
const host = () => ({ children: [], hidden: false, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, replaceChildren(...c) { this.children = c; }, appendChild(c) { this.children.push(c); return c; } });
const texts = (node) => {
  const own = typeof node.textContent === 'string' ? node.textContent : '';
  const kids = Array.isArray(node.children) ? node.children.map(texts).join(' | ') : '';
  return [own, kids].filter(Boolean).join(' | ');
};

test('a held call becomes one sentence naming the tool and the reason, in the page language', () => {
  const en = pendingLines('en', HELD, { titleFor: () => 'Write a file' });
  assert.equal(en.length, 2);
  assert.equal(en[0].title, 'Write a file');
  assert.match(en[0].sentence, /approval/i);
  assert.match(en[0].args, /path/);
  assert.ok(!en[0].args.includes('lib/a.js'), 'an argument value is not shown, only its name');
  const ar = pendingLines('ar', HELD);
  assert.match(ar[1].sentence, /[\u0600-\u06FF]/, 'Arabic gets an Arabic sentence');
  assert.equal(ar[1].title, 'pc.exec', 'no record title falls back to the tool id');
});

test('with nothing held the surface draws nothing at all', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountPendingSurface({ doc, root, runtime: fakeRuntime([]), lang: 'en' });
  const out = await panel.draw();
  assert.deepEqual(out, []);
  assert.equal(root.hidden, true);
  assert.equal(root.children.length, 0);
});

test('two held calls draw a title, both tools, both sentences and two answers each', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const panel = mountPendingSurface({ doc, root, runtime: fakeRuntime(), lang: 'en' });
  await panel.draw();
  assert.equal(root.hidden, false);
  const said = texts(root);
  assert.ok(said.includes(SHELL_STRINGS.en['shell.pending.title'].replace('{n}', '2')));
  assert.ok(said.includes('Write a file') && said.includes('Run a command'));
  const buttons = root.children.filter((c) => c.tag === 'div').flatMap((b) => b.children.filter((c) => c.tag === 'button'));
  assert.equal(buttons.filter((b) => b.textContent === SHELL_STRINGS.en['shell.pending.grant']).length, 2);
  assert.equal(buttons.filter((b) => b.textContent === SHELL_STRINGS.en['shell.pending.refuse']).length, 2);
});

test('answering goes through the runtime resolve once, and says what happened', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const runtime = fakeRuntime();
  const panel = mountPendingSurface({ doc, root, runtime, lang: 'en' });
  await panel.draw();
  const first = root.children.filter((c) => c.tag === 'div')[0];
  const grant = first.children.find((c) => c.textContent === SHELL_STRINGS.en['shell.pending.grant']);
  await grant.on.click();
  assert.deepEqual(runtime.calls, [['pending-1', 'grant']]);
  assert.ok(texts(root).includes(SHELL_STRINGS.en['shell.pending.granted'].replace('{tool}', 'Write a file')));
});

test('refusing answers with refuse and leaves the other held call waiting', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const runtime = fakeRuntime();
  const panel = mountPendingSurface({ doc, root, runtime, lang: 'en' });
  await panel.draw();
  const second = root.children.filter((c) => c.tag === 'div')[1];
  const refuse = second.children.find((c) => c.textContent === SHELL_STRINGS.en['shell.pending.refuse']);
  await refuse.on.click();
  assert.deepEqual(runtime.calls, [['pending-2', 'refuse']]);
  assert.ok(texts(root).includes(SHELL_STRINGS.en['shell.pending.refused'].replace('{tool}', 'Run a command')));
  assert.ok(texts(root).includes('Write a file'), 'the call nobody answered is still listed');
});

test('a resolution that fails is said, not drawn as success', async () => {
  const { doc } = fakeDoc();
  const root = host();
  const runtime = fakeRuntime(HELD, { 'pending-1': { fail: true } });
  const panel = mountPendingSurface({ doc, root, runtime, lang: 'ar' });
  await panel.draw();
  const first = root.children.filter((c) => c.tag === 'div')[0];
  const grant = first.children.find((c) => c.textContent === SHELL_STRINGS.ar['shell.pending.grant']);
  await grant.on.click();
  assert.ok(texts(root).includes(SHELL_STRINGS.ar['shell.pending.failed'].replace('{tool}', 'Write a file')));
});

test('every sentence this surface can draw exists in both languages', () => {
  const keys = ['shell.pending.title', 'shell.pending.args', 'shell.pending.grant', 'shell.pending.refuse', 'shell.pending.granted', 'shell.pending.refused', 'shell.pending.failed'];
  for (const lang of ['ar', 'en']) for (const k of keys) assert.equal(typeof SHELL_STRINGS[lang][k], 'string', `${lang} ${k}`);
});
