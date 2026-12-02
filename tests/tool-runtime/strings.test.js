// P7 slice 10(d): every string the panel, badge and notice show exists in Arabic and English. A key in one language only fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { COLLOQUIAL, hasWord } from '../helpers/colloquial.js';
import { MESSAGES, LANGS, DEFAULT_LANG, LANG_KEY, readLang, t, keys, direction } from '../../packages/tool-runtime/strings.js';

test('strings: both languages hold exactly the same keys, and none is empty', () => {
  const ar = Object.keys(MESSAGES.ar).sort();
  const en = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(ar, en, 'a key in one language only is the bug this test exists for');
  for (const lang of LANGS) {
    for (const [key, value] of Object.entries(MESSAGES[lang])) {
      assert.equal(typeof value, 'string', `${lang} ${key}`);
      assert.ok(value.trim().length > 0, `${lang} ${key} is empty`);
    }
  }
  assert.deepEqual(keys(), ar);
});

test('strings: the Arabic is Arabic and the English is English', () => {
  for (const key of keys()) {
    assert.match(MESSAGES.ar[key], /[\u0600-\u06FF]/, `ar ${key} has no Arabic letter`);
    assert.equal(/[\u0600-\u06FF]/.test(MESSAGES.en[key]), false, `en ${key} carries Arabic`);
  }
});

test('strings: no internal code or file name reaches a person', () => {
  for (const lang of LANGS) {
    for (const [key, value] of Object.entries(MESSAGES[lang])) {
      assert.equal(/E_TOOL|E_MODEL|forge\.|\.js\b|undefined|null/.test(value), false, `${lang} ${key}: ${value}`);
    }
  }
});

test('strings: a value is filled in, an unknown key is an error, and a missing value is left visible', () => {
  assert.equal(t('en', 'panel.enabled', { enabled: 3, total: 82 }), '3 of 82 enabled');
  assert.equal(t('ar', 'panel.enabled', { enabled: 3, total: 82 }), '3 من 82 أداة مفعّلة');
  assert.throws(() => t('en', 'panel.nope'), /not a key/);
  assert.throws(() => t('ar', 'panel.nope'), /not a key/);
  assert.equal(t('en', 'panel.network.hosts', {}), 'reaches {hosts}', 'a value nobody supplied stays visible rather than printing undefined');
});

test('r1: a missing or non-text value is never printed - the placeholder stays, and an object is an error', () => {
  assert.equal(t('en', 'panel.network.hosts', { hosts: undefined }), 'reaches {hosts}');
  assert.equal(t('en', 'panel.network.hosts', { hosts: null }), 'reaches {hosts}');
  assert.equal(t('en', 'panel.network.hosts', { hosts: 'r.jina.ai' }), 'reaches r.jina.ai');
  assert.equal(t('en', 'panel.enabled', { enabled: 0, total: 82 }), '0 of 82 enabled', 'zero is a value, not a missing one');
  assert.equal(t('en', 'panel.enabled', { enabled: false, total: 82 }), 'false of 82 enabled');
  assert.throws(() => t('en', 'panel.network.hosts', { hosts: { a: 1 } }), /not text/);
  assert.throws(() => t('en', 'panel.network.hosts', { hosts: ['a'] }), /not text/);
  assert.equal(t('en', 'panel.network.hosts', { hosts: '$& $1' }), 'reaches $& $1', 'a replacement pattern is inert');
});

test('r2/r3/r4: no plural agreement, both close labels exist, and the notice names the tool descriptions too', () => {
  assert.equal(t('ar', 'panel.sentCount', { count: 5 }), 'عدد الأدوات المُرسلة: 5');
  assert.equal(t('ar', 'panel.sentCount', { count: 1 }), 'عدد الأدوات المُرسلة: 1', 'the same wording works for one and many');
  assert.equal(t('en', 'panel.sentCount', { count: 5 }), 'Tools sent: 5');
  for (const key of ['panel.close', 'notice.close']) {
    assert.equal(typeof MESSAGES.ar[key], 'string', key);
    assert.equal(typeof MESSAGES.en[key], 'string', key);
  }
  assert.match(t('ar', 'notice.body', { provider: 'gemini' }), /وصف الأدوات/, 'the notice names the tool descriptions');
  assert.match(t('en', 'notice.body', { provider: 'gemini' }), /descriptions of the tools/);
});

test('strings: the language is read from one key, and anything unrecognised is Arabic', () => {
  const store = (v) => ({ getItem: (k) => (k === LANG_KEY ? v : null) });
  assert.equal(readLang(store('en')), 'en');
  assert.equal(readLang(store('AR')), 'ar');
  assert.equal(readLang(store('fr')), DEFAULT_LANG);
  assert.equal(readLang(store('')), DEFAULT_LANG);
  assert.equal(readLang(null), DEFAULT_LANG);
  assert.equal(readLang({ getItem: () => { throw new Error('no'); } }), DEFAULT_LANG);
  assert.equal(DEFAULT_LANG, 'ar', 'Arabic is the default, per the user\'s answer');
});

test('strings: with no usable preference the browser decides, so an English user is not handed Arabic', () => {
  const store = (v) => ({ getItem: (k) => (k === LANG_KEY ? v : null) });
  const withBrowser = (tag, fn) => {
    const saved = globalThis.window;
    globalThis.window = { navigator: { language: tag } };
    Object.defineProperty(globalThis, 'navigator', { value: globalThis.window.navigator, configurable: true, writable: true });
    try { return fn(); } finally {
      globalThis.window = saved;
      Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true, writable: true });
    }
  };
  assert.equal(withBrowser('en-US', () => readLang(store(''))), 'en', 'an English browser with no preference gets English');
  assert.equal(withBrowser('ar-EG', () => readLang(store(null))), 'ar');
  assert.equal(withBrowser('fr-FR', () => readLang(store(''))), 'en', 'a language the page does not have falls to English, not Arabic');
  assert.equal(withBrowser('en-US', () => readLang(store('fr'))), 'ar', 'a preference that is readable but unrecognised keeps the old answer');
  assert.equal(withBrowser('en-US', () => readLang(store('ar'))), 'ar', 'a stored preference still wins over the browser');
  assert.equal(withBrowser('en-US', () => readLang({ getItem: () => { throw new Error('blocked'); } })), 'en', 'a blocked store still reads as English in an English browser');
});

test('strings: direction follows the language', () => {
  assert.equal(direction('ar'), 'rtl');
  assert.equal(direction('en'), 'ltr');
  assert.equal(direction('xx'), 'rtl');
});

test('register: the Arabic interface is Fusha, and the colloquial register stays in the chat', () => {
  // The product's voice is Fusha; the chat with the user is Egyptian. These tokens are the ones that slipped into the table
  // before this pass, so the test fails on the old wording rather than describing a rule nobody checks. The list is shared
  // with the shell's table (tests/helpers/colloquial.js), so a marker cannot be pinned out of one table and slip into the other.
  for (const [key, value] of Object.entries(MESSAGES.ar)) {
    for (const word of COLLOQUIAL) {
      assert.equal(hasWord(value, word), false, `${key}: "${value}" carries the colloquial word "${word}"`);
    }
  }
});
