// The shell's own words: the header, the status line, the tab names, the chat box, the run light and the auto toggle.
//
// The table is only worth having if the page cannot drift from it, so this file checks both directions: every key the page
// names exists in both languages, and every key in the table is used somewhere. A translation is then one table entry, and a
// key nobody draws is dead weight the next person would translate for nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { SHELL_STRINGS, shellT, shellKeys, applyShell } from '../../packages/tool-runtime/shell.js';
import { COLLOQUIAL, hasWord } from '../helpers/colloquial.js';

const FILES = ['index.html', 'app.js', 'app2.js', 'app3.js', 'app4.js', 'app5.js', 'app7.js', 'app9.js', 'app11.js', 'visuals.js', 'packages/tool-runtime/local-model-status.js', 'app14.js', 'app16.js', 'packages/persistence/import-ui.js', 'packages/persistence/backup-ui.js', 'packages/persistence/fold-launcher.js', 'packages/persistence/step-store-states.js', 'packages/snapshots/switch.js', 'packages/persistence/copy-status-ui.js', 'packages/persistence/kept-copy.js', 'packages/approvals/pending-surface.js', 'core/forge-persistence-boot.js'];

/** Every `data-i18n*` key the page names, in the order it appears. */
function keysInPage() {
  const html = readFileSync('index.html', 'utf8');
  const out = [];
  for (const m of html.matchAll(/data-i18n(?:-placeholder|-title)?="([^"]+)"/g)) out.push(m[1]);
  return out;
}

/** The sources the shell's strings are drawn from: the page and the scripts that write into it. */
function sources() {
  return FILES.map((f) => ({ file: f, text: readFileSync(f, 'utf8') }));
}

test('shell: both languages hold exactly the same keys, and none is empty', () => {
  const ar = Object.keys(SHELL_STRINGS.ar).sort();
  const en = Object.keys(SHELL_STRINGS.en).sort();
  assert.deepEqual(ar, en, 'a key in one language only is the bug this test exists for');
  for (const lang of ['ar', 'en']) {
    for (const [key, value] of Object.entries(SHELL_STRINGS[lang])) {
      assert.equal(typeof value, 'string', `${lang} ${key}`);
      assert.ok(value.trim().length > 0, `${lang} ${key} is empty`);
    }
  }
  assert.deepEqual(shellKeys(), ar);
});

test('shell: the Arabic is Arabic, the English is English, and the Latin exceptions are named', () => {
  // Kept in Latin on purpose: the product name, the two concept tabs, and the technical tokens a person reads as tokens.
  const LATIN = ['shell.nav.brains', 'shell.nav.factory', 'shell.kind.gemini', 'shell.kind.groq', 'shell.cat.gemini.n', 'shell.cat.groq.n', 'shell.cat.openrouter.n'];
  for (const key of shellKeys()) {
    const ar = SHELL_STRINGS.ar[key];
    if (LATIN.includes(key)) assert.equal(/[\u0600-\u06FF]/.test(ar), false, `${key} is deliberately Latin`);
    else assert.match(ar, /[\u0600-\u06FF]/, `ar ${key} has no Arabic letter`);
    assert.equal(/[\u0600-\u06FF]/.test(SHELL_STRINGS.en[key]), false, `en ${key} carries Arabic`);
  }
  for (const key of LATIN) assert.equal(SHELL_STRINGS.ar[key], SHELL_STRINGS.en[key], `${key} is the same word in both`);
});

test('shell: Fusha, not the colloquial register the chat uses', () => {
  for (const key of shellKeys()) {
    for (const word of COLLOQUIAL) {
      assert.equal(hasWord(SHELL_STRINGS.ar[key], word), false, `${key}: "${SHELL_STRINGS.ar[key]}" carries "${word}"`);
    }
  }
});

test('shell: no internal code or file name reaches a person', () => {
  for (const lang of ['ar', 'en']) {
    for (const [key, value] of Object.entries(SHELL_STRINGS[lang])) {
      assert.equal(/E_TOOL|E_MODEL|forge\.|\.js\b|undefined|null/.test(value), false, `${lang} ${key}: ${value}`);
    }
  }
});

test('shell: every key the page names is in the table, and every key in the table is used', () => {
  const named = keysInPage();
  assert.ok(named.length >= 13, `the page names its shell strings (${named.length})`);
  for (const key of named) {
    assert.equal(typeof SHELL_STRINGS.ar[key], 'string', `index.html names ${key}, which the table does not have`);
    assert.equal(typeof SHELL_STRINGS.en[key], 'string', `index.html names ${key}, which English does not have`);
  }
  const src = sources();
  // `shell.title` is drawn by applyShell itself (the document's own title), so it appears in no page file. The staged-import pair
  // is drawn by showImportBlocked, which swaps the one node's sentence for the condition the gate found, so it is chosen in the
  // module rather than written in the page; tests/browser/import-blocked-380.playwright.mjs asserts both sentences on screen.
  const DRAWN_BY_MODULE = ['shell.title', 'shell.importStaged', 'shell.importStaged.hint'];
  // The run chips are built from a key family (`'shell.chip.' + k`), because one loop makes all of them; what matters is the
  // rendered result, and tests/browser/shell-380.playwright.mjs asserts each chip's visible words in the browser.
  const DYNAMIC = /'shell\.chip\.'\s*\+/;
  // The how-it-works panel builds its four label/body pairs in one loop (`'shell.how.' + k + '.label'`), so what matters there is
  // the rendered result too: tests/browser/how-panel-380.playwright.mjs asserts each label and both languages on the page.
  const HOW_DYNAMIC = /'shell\.how\.'\s*\+\s*k\s*\+\s*'\.(label|body)'/;
  // The backup block builds its reason/blocked/refused keys from the model's codes (`shell.backup.reason.${code}`); tests/persistence/backup-ui.test.js
  // asserts every key of the family exists in both languages and is drawn in the states it belongs to.
  const BACKUP_DYNAMIC = /shell\.backup\.(reason|blocked|refused|steps)\./;
  // The fold's reason sentences are drawn by the launcher, which does not exist yet (it never ships without the switch). Until it does
  // nobody draws them, so this family is exempt HERE and pinned instead by tests/persistence/fold-reasons.test.js (every FOLD_REASONS
  // code has an ar and en sentence). Remove this exemption when the launcher draws them.
  // The exemption ends by itself: the day the named launcher file exists the family is drawn, and from then on every key is checked like any other.
  const LAUNCHER_EXISTS = existsSync('packages/persistence/fold-launcher.js'); // the named file the launcher will be; a comment elsewhere cannot end the exemption
  const FOLD_UNTIL_LAUNCHER = LAUNCHER_EXISTS ? /(?!)/ : /^shell\.(fold\.reason|steps\.state|switch\.reason)\./;
  const uses = (key) => FOLD_UNTIL_LAUNCHER.test(key) || named.includes(key) || src.some((f) => f.text.includes(`'${key}'`)) || (key.startsWith('shell.backup.') && src.some((f) => BACKUP_DYNAMIC.test(f.text))) || (key.startsWith('shell.fold.reason.') && src.some((f) => f.text.includes("'shell.fold.reason.' +"))) || (/^shell\.launcher\.(action|refuse)\./.test(key) && src.some((f) => /`shell\.launcher\.(action|refuse)\.\$\{/.test(f.text))) || (key.startsWith('shell.chip.') && src.some((f) => DYNAMIC.test(f.text))) || (key.startsWith('shell.how.') && src.some((f) => HOW_DYNAMIC.test(f.text)));
  const unused = shellKeys().filter((key) => !DRAWN_BY_MODULE.includes(key) && !uses(key));
  assert.deepEqual(unused, [], 'a key nobody draws is a translation nobody sees');
});

test('shell: the page keeps the English sentence as its no-script fallback', () => {
  const html = readFileSync('index.html', 'utf8');
  // A page with no JavaScript still reads English: the element carries the table's English sentence, not an empty tag.
  for (const m of html.matchAll(/data-i18n="([^"]+)"[^>]*>([^<]*)</g)) {
    const [, key, text] = m;
    assert.equal(text.trim(), SHELL_STRINGS.en[key], `index.html's fallback for ${key} is the table's English`);
  }
});

test('shell: a value is filled in, and an unknown key is an error rather than a key shown to a person', () => {
  assert.equal(shellT('ar', 'shell.providers.available', { n: 2, m: 3 }), '2 من 3 مزوّد متاح');
  assert.equal(shellT('en', 'shell.providers.available', { n: 2, m: 3 }), '2 of 3 providers available');
  assert.throws(() => shellT('ar', 'shell.nope'), /not a key/);
  assert.equal(shellT('en', 'shell.providers.until', {}), '{name} until {time}', 'a value nobody supplied stays visible');
  assert.equal(shellT('xx', 'shell.send'), 'إرسال', 'an unrecognised language is the default, never a half-drawn page');
});

test('shell: applying it fills the page from the table, sets the language, and touches no layout direction', () => {
  const nodes = [];
  const mk = (tag, attrs) => {
    const n = {
      tagName: tag, attrs: { ...attrs }, textContent: attrs && attrs.text ? attrs.text : '',
      getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
    };
    nodes.push(n);
    return n;
  };
  const nav = mk('button', { 'data-i18n': 'shell.nav.chat', text: 'Chat' });
  const input = mk('textarea', { 'data-i18n-placeholder': 'shell.placeholder' });
  const newBtn = mk('button', { 'data-i18n': 'shell.new', 'data-i18n-title': 'shell.new.title', text: 'New' });
  const html = mk('html', { lang: 'en' });
  const doc = {
    documentElement: html,
    title: 'Forge - free AI engineer',
    querySelectorAll(sel) {
      const want = sel === '[data-i18n]' ? 'data-i18n' : sel === '[data-i18n-placeholder]' ? 'data-i18n-placeholder' : 'data-i18n-title';
      return nodes.filter((n) => n.attrs[want] !== undefined);
    },
  };
  const out = applyShell(doc, 'ar');
  assert.equal(out.lang, 'ar');
  assert.equal(nav.textContent, 'محادثة', 'the tab is named from the table');
  assert.equal(input.attrs.placeholder, 'أريد موقعًا أو لعبة أو تطبيقًا...', 'the chat box is the first thing a person reads');
  assert.equal(newBtn.textContent, 'جديد');
  assert.equal(newBtn.attrs.title, 'مشروع جديد');
  assert.equal(doc.title, SHELL_STRINGS.ar['shell.title']);
  assert.equal(html.attrs.lang, 'ar', 'the document says which language it is in');
  assert.equal(html.attrs.dir, undefined, 'the layout direction is a layout decision, not a strings one');
  // English is the same call with the other language: no separate path, so the two cannot drift.
  applyShell(doc, 'en');
  assert.equal(nav.textContent, 'Chat');
  assert.equal(input.attrs.placeholder, 'I want a website / game / app...');
  assert.equal(doc.title, SHELL_STRINGS.en['shell.title']);
  assert.throws(() => applyShell(null, 'ar'), /document/);
});

test('shell: every English banner line starts with a capital, and no string carries a day/month/year number date', () => {
  const banners = Object.keys(SHELL_STRINGS.en).filter((k) => /^shell\.(secondInstance|storageTooSmall|flushFailed|importBlocked|importStaged|importEntry|restored|copy)/.test(k));
  assert.ok(banners.length >= 14, 'the banner and status lines are found');
  for (const k of banners) assert.match(SHELL_STRINGS.en[k], /^[A-Z{"]/, `${k} starts with a capital: ${SHELL_STRINGS.en[k]}`);
  for (const [k, v] of Object.entries(SHELL_STRINGS.en)) assert.ok(!/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/.test(v), `${k} has no ambiguous numeric date`);
});
