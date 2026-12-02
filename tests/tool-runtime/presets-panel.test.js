// P7 post-10, idea 4, slice 3: the permission row and the held calls, as the panel draws them.
// What this proves: three presets are drawn with the one in force marked, the row says what that preset still asks for and that a
// preset does not touch the helper, and a held call carries its own id and the two answers - grant and refuse - as buttons.
import test from 'node:test';
import assert from 'node:assert/strict';

import { toolLabel } from '../../packages/tool-runtime/labels.js';
import { renderPanel, panelText } from '../../packages/tool-runtime/panel.js';
import { t } from '../../packages/tool-runtime/strings.js';

/** A document with just enough surface for the panel: createElement, and nothing else. */
function doc() {
  const mk = (tag) => ({
    tagName: tag, attrs: {}, children: [], textContent: '', className: '',
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(type, fn) { (this.listeners = this.listeners || {})[type] = fn; },
    click() { if (this.listeners && this.listeners.click) this.listeners.click(); },
  });
  return { createElement: mk };
}
const root = () => doc().createElement('div');
const find = (node, pred, out = []) => {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const c of node.children || []) find(c, pred, out);
  return out;
};
const section = (r, attr) => find(r, (n) => n.attrs && n.attrs[attr] !== undefined)[0] || null;

test('presets panel: the row draws three presets, marks the one in force, and says what it still asks for', () => {
  const d = doc();
  const r = root();
  renderPanel({ doc: d, root: r, lang: 'ar', records: [], presets: { current: 'safe-auto', onPick() {} } });
  const box = section(r, 'data-forge-presets');
  assert.ok(box, 'the permission row is drawn');
  const buttons = find(box, (n) => n.tagName === 'button');
  assert.deepEqual(buttons.map((b) => b.attrs['data-preset']), ['ask-all', 'safe-auto', 'full-auto']);
  assert.deepEqual(buttons.map((b) => b.textContent), [t('ar', 'preset.askAll'), t('ar', 'preset.safeAuto'), t('ar', 'preset.fullAuto')]);
  assert.deepEqual(buttons.filter((b) => b.attrs['data-current'] === '1').map((b) => b.attrs['data-preset']), ['safe-auto']);
  const text = panelText({ root: r }).join('\n');
  assert.ok(text.includes(t('ar', 'preset.what.safeAuto')), 'the row says what safe-auto still asks for');
  assert.ok(text.includes(t('ar', 'preset.moneyLine')), 'the row carries the standing money line');
  assert.ok(text.includes(t('ar', 'preset.title')));
});

test('presets panel: each preset draws its own sentence and never another one\'s', () => {
  const others = { askAll: ['safeAuto', 'fullAuto'], safeAuto: ['askAll', 'fullAuto'], fullAuto: ['askAll', 'safeAuto'] };
  const camel = { 'ask-all': 'askAll', 'safe-auto': 'safeAuto', 'full-auto': 'fullAuto' };
  for (const preset of ['ask-all', 'safe-auto', 'full-auto']) {
    const r = root();
    renderPanel({ doc: doc(), root: r, lang: 'ar', records: [], presets: { current: preset, onPick() {} } });
    const text = panelText({ root: r }).join('\n');
    assert.ok(text.includes(t('ar', `preset.what.${camel[preset]}`)), `ar/${preset}: its own sentence is drawn`);
    for (const other of others[camel[preset]]) {
      assert.equal(text.includes(t('ar', `preset.what.${other}`)), false, `ar/${preset}: ${other}'s sentence is not drawn`);
    }
    assert.ok(text.includes(t('ar', 'preset.moneyLine')), `ar/${preset}: the money line is drawn`);
  }
});

test('presets panel: pressing a preset calls back with its name, and draws nothing itself', () => {
  const picked = [];
  const r = root();
  renderPanel({ doc: doc(), root: r, lang: 'en', records: [], presets: { current: 'ask-all', onPick: (name) => picked.push(name) } });
  const buttons = find(section(r, 'data-forge-presets'), (n) => n.tagName === 'button');
  buttons[2].click();
  assert.deepEqual(picked, ['full-auto']);
  // The row still shows what it was handed: the panel does not decide the preset changed.
  assert.equal(find(r, (n) => n.attrs && n.attrs['data-current'] === '1')[0].attrs['data-preset'], 'ask-all');
});

test('presets panel: a held call carries its id, its sentence and the two answers', () => {
  const granted = [];
  const refused = [];
  const r = root();
  renderPanel({
    doc: doc(), root: r, lang: 'ar', records: [],
    pending: {
      items: [
        { id: 'pending-7', tool: 'project.write', line: 'يحتاج موافقتك: الإذن الحالي: يسألني قبل أي شيء' },
        { id: 'pending-8', tool: 'fs.write', line: 'يحتاج موافقتك: الإذن الحالي: يسألني قبل أي شيء' },
      ],
      onGrant: (id) => granted.push(id),
      onRefuse: (id) => refused.push(id),
    },
  });
  const box = section(r, 'data-forge-pending');
  assert.ok(box);
  const item = find(box, (n) => n.attrs && n.attrs['data-pending-id'] !== undefined)[0];
  assert.equal(item.attrs['data-pending-id'], 'pending-7');
  const text = panelText({ root: box }).join('\n');
  assert.ok(text.includes('project.write'));
  assert.ok(text.includes('يحتاج موافقتك'));
  // A held call is named the same way a list row is: the Arabic label, with the Latin id on the name for anyone who needs it.
  const held = find(box, (n) => n.attrs && n.attrs['data-pending-id'] === 'pending-8')[0];
  const heldName = find(held, (n) => n.attrs && n.attrs.title === 'fs.write')[0];
  assert.ok(heldName, 'the held call keeps its Latin id');
  assert.equal(heldName.textContent, toolLabel('fs.write', 'ar'), 'the held call is named by its Arabic label');
  const grant = find(item, (n) => n.attrs && n.attrs['data-pending-grant'] !== undefined)[0];
  const refuse = find(item, (n) => n.attrs && n.attrs['data-pending-refuse'] !== undefined)[0];
  assert.equal(grant.textContent, t('ar', 'preset.grant'));
  assert.equal(refuse.textContent, t('ar', 'preset.refuse'));
  grant.click();
  refuse.click();
  assert.deepEqual(granted, ['pending-7']);
  assert.deepEqual(refused, ['pending-7']);
});

test('presets panel: nothing waiting says so, and an answer is drawn with its tone', () => {
  const empty = root();
  renderPanel({ doc: doc(), root: empty, lang: 'en', records: [], pending: { items: [] } });
  assert.ok(panelText({ root: empty }).includes(t('en', 'preset.pendingNone')));

  const answered = root();
  renderPanel({ doc: doc(), root: answered, lang: 'en', records: [], pending: { items: [], lastLine: t('en', 'preset.refusedByUser'), lastTone: 'refused' } });
  const outcome = find(answered, (n) => n.attrs && n.attrs['data-pending-outcome'] !== undefined)[0];
  assert.equal(outcome.attrs['data-pending-outcome'], 'refused');
  assert.ok(panelText({ root: outcome }).join('').includes(t('en', 'preset.refusedByUser')));
});
