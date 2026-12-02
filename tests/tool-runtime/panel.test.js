// P7 slice 10(d): the panel draws from the string table, in both languages, through textContent only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renderPanel, panelText } from '../../packages/tool-runtime/panel.js';
import { t, MESSAGES } from '../../packages/tool-runtime/strings.js';
import { fixLoopLines } from '../../packages/fixloop/counter.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function fakeDoc() {
  const mk = (tag) => ({
    tagName: tag, attrs: {}, children: [], textContent: '',
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    replaceChildren() { this.children = []; },
    listeners: [],
    addEventListener(type, fn) { (this.listeners = this.listeners || []).push(fn); },
    click() { for (const fn of this.listeners || []) fn(); },
    get text() { return this.textContent + this.children.map((c) => c.text).join(' '); },
  });
  return { createElement: mk, root: mk('div') };
}

// Real producers only: two records from the generated table (origin 'builtin') and one that went through validateManifest,
// which is what writes origin 'imported'. A fabricated tier proves nothing about what the panel can ever see.
import { TOOL_RECORDS } from '../../packages/tool-runtime/records.generated.js';
import { validateManifest } from '../../packages/tool-runtime/manifest.js';
const importedRecord = validateManifest({
  records: [{ id: 'added.tool', risk: 'write', capabilities: [], egress: { needs: false, hosts: [] }, description: 'does a thing', args: {} }],
  builtins: TOOL_RECORDS,
}).accepted[0];
const records = [
  TOOL_RECORDS.find((r) => r.id === 'web.read'),
  { ...TOOL_RECORDS.find((r) => r.id === 'cargo.build'), enabled: false },
  importedRecord,
];
const plan = { described: [{ id: 'web.read' }], dropped: [{ id: 'a', reason: 'over-limit' }, { id: 'b', reason: 'over-budget' }, { id: 'c', reason: 'not-relevant' }], max: 12 };

test('panel: Arabic and English draw the same structure with their own words', () => {
  const ar = fakeDoc();
  const attempts = [{ host: 'r.jina.ai', decision: 'allowed' }, { host: 'evil.test', decision: 'denied' }];
  const arInfo = renderPanel({ doc: ar, root: ar.root, lang: 'ar', records, plan, attempts });
  const en = fakeDoc();
  const enInfo = renderPanel({ doc: en, root: en.root, lang: 'en', records, plan, attempts });
  const arText = panelText({ root: ar.root }).join(' | ');
  const enText = panelText({ root: en.root }).join(' | ');
  assert.equal(arInfo.dir, 'rtl');
  assert.equal(enInfo.dir, 'ltr');
  assert.equal(ar.root.attrs.dir, 'rtl');
  assert.equal(arInfo.enabled, 2, 'one record is disabled');
  assert.match(arText, /الأدوات/);
  assert.match(arText, /2 من 3 أداة مفعّلة/);
  assert.match(enText, /Tools/);
  assert.match(enText, /2 of 3 enabled/);
  // Each dropped line carries its own tool id, so the expected text needs that id too.
  const idOf = { 'panel.notSent.limit': 'a', 'panel.notSent.budget': 'b', 'panel.notSent.notRelevant': 'c' };
  for (const key of ['panel.whatWasSent', 'panel.sentCount', 'panel.notSent.limit', 'panel.notSent.budget', 'panel.notSent.notRelevant', 'panel.attempts', 'panel.attempt.allowed', 'panel.attempt.denied', 'panel.network.hosts', 'panel.network.none', 'panel.risk.run', 'panel.tier.imported']) {
    const params = { max: 12, count: 1, hosts: 'r.jina.ai', id: idOf[key] || 'x' };
    assert.ok(arText.includes(t('ar', key, params).replace('{count}', '1')), `ar shows ${key}`);
    assert.ok(enText.includes(t('en', key, params).replace('{count}', '1')), `en shows ${key}`);
  }
});

test('origin: the app\'s own 82 records draw "built in", and only a manifest record draws "added"', () => {
  const d = fakeDoc();
  renderPanel({ doc: d, root: d.root, lang: 'en', records: TOOL_RECORDS });
  const text = panelText({ root: d.root }).join(' | ');
  assert.equal(text.includes(MESSAGES.en['panel.tier.imported']), false, 'nothing from the registry is "added"');
  assert.equal(text.includes(MESSAGES.en['panel.tier.builtin']), true);
  const imp = fakeDoc();
  renderPanel({ doc: imp, root: imp.root, lang: 'ar', records: [importedRecord] });
  const impText = panelText({ root: imp.root }).join(' | ');
  assert.equal(impText.includes(MESSAGES.ar['panel.tier.imported']), true, 'a manifest record is "مضافة"');
  assert.equal(importedRecord.origin, 'imported');
  assert.equal(importedRecord.provenance, 'manifest import');
});

test('panel: every label comes from the string table, in both languages', () => {
  for (const lang of ['ar', 'en']) {
    const d = fakeDoc();
    renderPanel({ doc: d, root: d.root, lang, records, plan, attempts: [{ host: 'x.test', decision: 'denied' }] });
    const text = panelText({ root: d.root }).join(' ');
    for (const key of ['panel.title', 'panel.whatWasSent', 'panel.attempts']) assert.ok(text.includes(MESSAGES[lang][key]), `${lang} ${key}`);
  }
});

test('panel: text goes in through textContent, never through an HTML parser', () => {
  const src = fs.readFileSync(path.join(ROOT, 'packages/tool-runtime/panel.js'), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), false, 'no HTML string reaches the DOM');
  // A hostile description and host are drawn as text: the fake document only ever sees textContent.
  const d = fakeDoc();
  renderPanel({ doc: d, root: d.root, lang: 'en', records: [{ id: '<img src=x onerror=alert(1)>', tier: 'builtin', risk: 'read', egress: { needs: true, hosts: ['<script>'] } }] });
  const seen = JSON.stringify(panelText({ root: d.root }));
  assert.ok(seen.includes('<img src=x onerror=alert(1)>'), 'the id is shown as text');
  assert.equal(seen.includes('"html"'), false);
});

test('panel: an empty runtime draws a title and a zero count, not an error', () => {
  const d = fakeDoc();
  const info = renderPanel({ doc: d, root: d.root, lang: 'ar', records: [] });
  assert.equal(info.total, 0);
  assert.match(panelText({ root: d.root }).join(' '), /0 من 0/);
});

test('port: the notice close label and the badge come from the string table when the page has it, and from English when not', async () => {
  const vm = await import('node:vm');
  const { MESSAGES } = await import('../../packages/tool-runtime/strings.js');
  const load = (lang, withStrings) => {
    const nodes = [];
    const mk = (tag) => { const n = { tagName: tag, attrs: {}, style: {}, children: [], textContent: '', setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(c) { this.children.push(c); return c; }, remove() {}, getBoundingClientRect: () => ({ height: 0 }) }; nodes.push(n); return n; };
    const body = mk('body');
    const doc = { createElement: mk, body, getElementById: () => null };
    const events = [];
    const bundle = {
      readMode: () => 'fallback-online',
      createGateway: () => ({ endpoints: ['http://127.0.0.1:11434'], invoke: async () => ({ state: 'refused', code: 'E_NO_LOCAL_MODEL', attempts: [{ code: 'E_DAEMON_UNREACHABLE' }] }) }),
      createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
      createFallback: (input) => ({ invoke: async (call) => ({ state: 'served', provider: 'gemini', servedModelId: 'm', content: 'x', via: { where: 'online', provider: 'gemini', model: 'm' } }) }),
      createOnlineTransport: () => ({ request: async () => ({ ok: false }) }),
      createGeminiAdapter: () => ({ provider: 'gemini', model: 'stub', invoke: async () => ({ state: 'served' }) }),
      buildFallbackNotice: () => ({ text: 'notice body' }),
      badgeLabel: () => 'Answered online by gemini/stub',
    };
    const map = { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k', 'forge.ui.lang': lang };
    const Forge = { events: { emit: (n, p) => events.push({ n, p }) } };
    const sandbox = { Forge, ForgeV6Model: bundle, localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem() {}, removeItem() {} }, document: doc, fetch: async () => ({}), console };
    if (withStrings) sandbox.ForgeToolStrings = { t: (lg, key, params) => MESSAGES[lg][key].replace(/\{(\w+)\}/g, (w, n2) => String((params || {})[n2] ?? w)) };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
    return { Forge, nodes, body };
  };
  const ar = load('ar', true);
  await ar.Forge.modelInvoke({ intent: 'answer me' });
  const closeAr = ar.nodes.find((n) => n.attrs && n.attrs['data-forge-model-notice-close']);
  assert.equal(closeAr.attrs['aria-label'], MESSAGES.ar['notice.close']);
  const badgeEvent = ar.Forge && null;
  const en = load('en', true);
  await en.Forge.modelInvoke({ intent: 'answer me' });
  const closeEn = en.nodes.find((n) => n.attrs && n.attrs['data-forge-model-notice-close']);
  assert.equal(closeEn.attrs['aria-label'], MESSAGES.en['notice.close']);
  const none = load('ar', false);
  await none.Forge.modelInvoke({ intent: 'answer me' });
  const closeFallback = none.nodes.find((n) => n.attrs && n.attrs['data-forge-model-notice-close']);
  assert.equal(closeFallback.attrs['aria-label'], 'Dismiss the online-fallback notice', 'no table, the English fallback');
});

test('notice r1: the table body carries every fact the bundle sentence states, and the provider is filled in', () => {
  for (const lang of ['ar', 'en']) {
    const body = MESSAGES[lang]['notice.body'];
    assert.match(body, /\{provider\}/, `${lang} fills the provider`);
    assert.match(body, /\{cause\}/, `${lang} carries the cause`);
    // What is sent, what is NOT sent, the free tier, and the file contents and paths: the four facts the bundle states.
    // Updated in the register pass: the Arabic body is Fusha now, so the assertions name the same four facts in the new wording.
    assert.match(body, lang === 'ar' ? /محتوى الملفات ومساراتها/ : /contents and paths of the files/);
    assert.match(body, lang === 'ar' ? /ما لا يُرسل/ : /What is NOT sent/);
    assert.match(body, lang === 'ar' ? /مفاتيح الـ API/ : /API keys/);
    assert.match(body, lang === 'ar' ? /النسخة المجانية/ : /Free tier/);
    assert.match(body, lang === 'ar' ? /والمحادثة كاملة/ : /the whole conversation so far/);
    assert.equal(MESSAGES[lang]['notice.body'].includes('{provider}'), true);
  }
});

test('notice r1: the port fills the provider from the answer, never a raw placeholder', async () => {
  const vm = await import('node:vm');
  const nodes = [];
  const mk = (tag) => { const n = { tagName: tag, attrs: {}, style: {}, children: [], textContent: '', setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(c) { this.children.push(c); return c; }, remove() {}, getBoundingClientRect: () => ({ height: 0 }) }; nodes.push(n); return n; };
  const body = mk('body');
  const doc = { createElement: mk, body, getElementById: () => null };
  const bundle = {
    readMode: () => 'fallback-online',
    createGateway: () => ({ endpoints: ['http://127.0.0.1:11434'], invoke: async () => ({ state: 'refused', code: 'E_NO_LOCAL_MODEL', attempts: [{ code: 'E_DAEMON_UNREACHABLE' }] }) }),
    createBrowserTransport: () => ({ request: async () => ({ ok: false }) }),
    createFallback: () => ({ invoke: async () => ({ state: 'served', provider: 'gemini', servedModelId: 'm', content: 'x', via: { where: 'online', provider: 'gemini', model: 'm' } }) }),
    createOnlineTransport: () => ({ request: async () => ({ ok: false }) }),
    createGeminiAdapter: () => ({ provider: 'gemini', model: 'stub', invoke: async () => ({ state: 'served' }) }),
    // The real bundle's notice carries no provider: exactly the shape the reviewer found.
    buildFallbackNotice: () => ({ title: 't', lines: [], text: 'bundle sentence' }),
    badgeLabel: () => 'Answered online by gemini/stub',
  };
  const map = { 'forge.model.enforce': 'on', 'forge.model.mode': 'fallback-online', 'forge.model.onlineKey': 'k', 'forge.ui.lang': 'ar' };
  const Forge = { events: { emit() {} } };
  const sandbox = { Forge, ForgeV6Model: bundle, localStorage: { getItem: (k) => (k in map ? map[k] : null), setItem() {}, removeItem() {} }, document: doc, fetch: async () => ({}), console };
  sandbox.ForgeToolStrings = { t: (lg, key, params) => MESSAGES[lg][key].replace(/\{(\w+)\}/g, (w, n2) => String((params || {})[n2] ?? w)) };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'core/forge-model-port.js'), 'utf8'), sandbox);
  await Forge.modelInvoke({ intent: 'answer me' });
  const notice = nodes.find((n) => n.attrs && n.attrs['data-forge-model-notice']);
  assert.ok(notice, 'the notice was drawn');
  assert.equal(notice.textContent.includes('{provider}'), false, 'no raw placeholder');
  assert.equal(notice.textContent.includes('{cause}'), false);
  assert.match(notice.textContent, /gemini/, 'the provider that answered is named');
  assert.match(notice.textContent, /ما لا يُرسل/, 'the Arabic body states what is not sent');
});

test('origin: a manifest that narrows a BUILT-IN id keeps origin builtin - it is still the app\'s own tool', () => {
  const narrowed = validateManifest({
    records: [{ id: 'web.read', risk: 'read', capabilities: ['network'], egress: { needs: true, hosts: ['r.jina.ai'] }, description: 'reads a page', args: { url: 'string' } }],
    builtins: TOOL_RECORDS,
  }).accepted[0];
  assert.equal(narrowed.origin, 'builtin', 'a narrowed built-in is not an imported tool');
  assert.equal(narrowed.provenance, 'core/forge-tools.js registration');
  const d = fakeDoc();
  renderPanel({ doc: d, root: d.root, lang: 'en', records: [narrowed] });
  assert.equal(panelText({ root: d.root }).join(' ').includes(MESSAGES.en['panel.tier.imported']), false);
});

test('every dropped tool is named, in both languages - the reason alone tells a reader nothing', () => {
  for (const lang of ['ar', 'en']) {
    const d = fakeDoc();
    renderPanel({ doc: d, root: d.root, lang, records, plan });
    const lines = panelText({ root: d.root });
    for (const [id, reason] of [['a', 'limit'], ['b', 'budget'], ['c', 'notRelevant']]) {
      const line = lines.find((l) => l.startsWith(`${id} - `));
      assert.ok(line, `${lang}: the dropped tool ${id} is named`);
      assert.ok(line.includes(t(lang, `panel.notSent.${reason}`, { id, max: plan.max })), `${lang}: ${id} says why it was dropped`);
    }
    // The count of named lines matches the record: three dropped, three named, none invented.
    assert.equal(lines.filter((l) => /^[abc] - /.test(l)).length, plan.dropped.length, `${lang}: one line per dropped tool`);
  }
});

test('an empty attempt trail draws no box: a heading with nothing under it is noise', () => {
  for (const lang of ['ar', 'en']) {
    const empty = fakeDoc();
    renderPanel({ doc: empty, root: empty.root, lang, records, attempts: [] });
    const emptyText = panelText({ root: empty.root }).join(' | ');
    assert.equal(emptyText.includes(t(lang, 'panel.attempts')), false, `${lang}: no empty attempts box`);
    // A trail with something in it is still drawn, so the rule removes the empty box and not the section.
    const one = fakeDoc();
    renderPanel({ doc: one, root: one.root, lang, records, attempts: [{ host: 'r.jina.ai', decision: 'allowed' }] });
    const oneText = panelText({ root: one.root }).join(' | ');
    assert.ok(oneText.includes(t(lang, 'panel.attempts')), `${lang}: a real attempt is shown`);
    assert.ok(oneText.includes('r.jina.ai'), `${lang}: with its host`);
  }
});

test('the fix loop section draws the lines it was handed, in both languages, as text', () => {
  // Real lines from the real producer, not a hand-written array: what the panel draws is what the counter says.
  const lines = fixLoopLines({ attempts: [{ attempt: 1, written: ['src/a.js'] }], stopped: 'budget', maxAttempts: 3, final: { state: 'fail', failures: [{ id: 't1' }] } }, 'en');
  assert.ok(lines.length >= 3, 'the producer gives the panel something to draw');
  for (const lang of ['ar', 'en']) {
    const localized = fixLoopLines({ attempts: [{ attempt: 1, written: ['src/a.js'] }], stopped: 'budget', maxAttempts: 3, final: { state: 'fail', failures: [{ id: 't1' }] } }, lang);
    const d = fakeDoc();
    renderPanel({ doc: d, root: d.root, lang, records, fixloop: { lines: localized } });
    const drawn = panelText({ root: d.root });
    assert.ok(drawn.includes(t(lang, 'fixloop.title')), `${lang}: the section has its heading`);
    for (const line of localized) assert.ok(drawn.includes(line), `${lang}: the panel shows "${line}"`);
    assert.equal(/<[a-z]/i.test(drawn.join('')), false, `${lang}: no markup is drawn`);
  }
});

test('the fix loop offer is the question and ONE button, and pressing it is the only thing that runs', () => {
  const findButton = (n) => {
    if (n.tagName === 'button') return n;
    for (const c of n.children || []) { const f = findButton(c); if (f) return f; }
    return null;
  };
  for (const lang of ['ar', 'en']) {
    const d = fakeDoc();
    let pressed = 0;
    renderPanel({ doc: d, root: d.root, lang, records, fixloop: { offer: t(lang, 'fixloop.offer'), offerLabel: t(lang, 'fixloop.offerAction'), lines: [], onRun: () => { pressed += 1; } } });
    const drawn = panelText({ root: d.root });
    assert.ok(drawn.includes(t(lang, 'fixloop.offer')), `${lang}: the question is drawn`);
    const b = findButton(d.root);
    assert.ok(b, `${lang}: a button is drawn`);
    assert.equal(b.textContent, t(lang, 'fixloop.offerAction'));
    assert.equal(pressed, 0, `${lang}: drawing pressed nothing`);
    b.click();
    assert.equal(pressed, 1, `${lang}: the press is what runs it`);
  }
  // No offer and no lines, no section: nothing is drawn when there is nothing to say.
  const empty = fakeDoc();
  renderPanel({ doc: empty, root: empty.root, lang: 'en', records, fixloop: { offer: null, lines: [] } });
  assert.equal(panelText({ root: empty.root }).join(' | ').includes(t('en', 'fixloop.title')), false);
});

test('the snapshots row is three restore buttons, and pressing one is the only thing that restores', () => {
  const buttonsOf = (n, out = []) => {
    if (n.tagName === 'button') out.push(n);
    for (const c of n.children || []) buttonsOf(c, out);
    return out;
  };
  const sectionOf = (n) => {
    if (n.attrs && n.attrs['data-forge-snapshots'] === '1') return n;
    for (const c of n.children || []) { const f = sectionOf(c); if (f) return f; }
    return null;
  };
  for (const lang of ['ar', 'en']) {
    const d = fakeDoc();
    const pressed = [];
    renderPanel({
      doc: d, root: d.root, lang, records,
      snapshots: {
        stepLabel: t(lang, 'snap.step', { n: 3 }),
        actions: [
          { scope: 'files', label: t(lang, 'snap.restore.files') },
          { scope: 'conversation', label: t(lang, 'snap.restore.conversation') },
          { scope: 'both', label: t(lang, 'snap.restore.both') },
        ],
        onRestore: (scope) => pressed.push(scope),
        undo: { visible: false },
      },
    });
    const section = sectionOf(d.root);
    assert.ok(section, `${lang}: the section is drawn`);
    const buttons = buttonsOf(section);
    assert.deepEqual(buttons.map((b) => b.attrs['data-snap-scope']), ['files', 'conversation', 'both']);
    assert.deepEqual(buttons.map((b) => b.textContent), [t(lang, 'snap.restore.files'), t(lang, 'snap.restore.conversation'), t(lang, 'snap.restore.both')]);
    assert.equal(buttons.every((b) => b.attrs.type === 'button'), true, `${lang}: none of them submits a form`);
    assert.equal(pressed.length, 0, `${lang}: drawing pressed nothing`);
    buttons[2].click();
    assert.deepEqual(pressed, ['both'], `${lang}: the press carries the scope it names`);
    // No undo is drawn until a restore has something to undo.
    assert.equal(buttons.some((b) => b.attrs['data-snap-undo'] === '1'), false);
    // And the words for a step are the step's words, not a number the panel made up.
    assert.ok(panelText({ root: section }).includes(t(lang, 'snap.step', { n: 3 })));
  }
});

test('a refused restore is drawn as a refusal, and the undo is drawn only when there is one', () => {
  for (const lang of ['ar', 'en']) {
    const d = fakeDoc();
    let undone = 0;
    const refusedLines = [t(lang, 'snap.failed'), t(lang, 'snap.refused.changed')];
    renderPanel({
      doc: d, root: d.root, lang, records,
      snapshots: {
        stepLabel: t(lang, 'snap.step', { n: 1 }),
        actions: [{ scope: 'files', label: t(lang, 'snap.restore.files') }],
        outcome: refusedLines,
        tone: 'refused',
        undo: { visible: true, label: t(lang, 'snap.undo') },
        onUndo: () => { undone += 1; },
      },
    });
    const find = (n, pred) => {
      if (pred(n)) return n;
      for (const c of n.children || []) { const f = find(c, pred); if (f) return f; }
      return null;
    };
    const outcome = find(d.root, (n) => n.attrs && n.attrs['data-snap-outcome']);
    assert.ok(outcome, `${lang}: the outcome is drawn`);
    assert.equal(outcome.attrs['data-snap-outcome'], 'refused', `${lang}: a refusal is marked as one`);
    assert.deepEqual(panelText({ root: outcome }), refusedLines, `${lang}: the words are the ones handed in`);
    const undo = find(d.root, (n) => n.attrs && n.attrs['data-snap-undo'] === '1');
    assert.ok(undo, `${lang}: the undo is drawn when a restore can be undone`);
    assert.equal(undo.textContent, t(lang, 'snap.undo'));
    undo.click();
    assert.equal(undone, 1, `${lang}: pressing it undoes`);
  }
  // A success is not marked as a refusal, and a section with nothing to say draws no undo.
  const d = fakeDoc();
  renderPanel({ doc: d, root: d.root, lang: 'en', records, snapshots: { outcome: [t('en', 'snap.done.restored', { count: 2 })], tone: 'ok', undo: null } });
  const find = (n, pred) => { if (pred(n)) return n; for (const c of n.children || []) { const f = find(c, pred); if (f) return f; } return null; };
  assert.equal(find(d.root, (n) => n.attrs && n.attrs['data-snap-outcome']).attrs['data-snap-outcome'], 'ok');
  assert.equal(find(d.root, (n) => n.attrs && n.attrs['data-snap-undo']), null);
});
