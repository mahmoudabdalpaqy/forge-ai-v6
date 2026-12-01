// P7 slice 10(d): every string the panel, badge and notice show exists in Arabic and English. A key in one language only fails.
import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(t('ar', 'panel.enabled', { enabled: 3, total: 82 }), '3 من 82 مفعّلة');
  assert.throws(() => t('en', 'panel.nope'), /not a key/);
  assert.throws(() => t('ar', 'panel.nope'), /not a key/);
  assert.equal(t('en', 'panel.network.hosts', {}), 'reaches {hosts}', 'a value nobody supplied stays visible rather than printing undefined');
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

test('strings: direction follows the language', () => {
  assert.equal(direction('ar'), 'rtl');
  assert.equal(direction('en'), 'ltr');
  assert.equal(direction('xx'), 'rtl');
});
