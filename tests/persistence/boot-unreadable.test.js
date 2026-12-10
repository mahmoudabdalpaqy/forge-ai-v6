// A saved copy exists but cannot be opened, and the app's own copy is empty: the gate used to just open on an empty app.
// The boot script is run for real in a vm window with fakes for the persistence module, the key store and the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { SHELL_STRINGS } from '../../packages/tool-runtime/shell.js';

const SRC = readFileSync('core/forge-persistence-boot.js', 'utf8');

const FIVE = ['forge.cfg', 'forge.files', 'forge.brains.registry', 'forge.brains.registry.checksums', 'forge.v6.planning'];
function run({ materialise, lang = 'ar', setFails = false, setLies = false }) {
  const events = [];
  const held = new Map([['forge.files', '{"a.js":"1"}'], ['forge.hist', '[]'], ['forge.cfg', 'c'], ['forge.brains.registry', 'r'], ['forge.brains.registry.checksums', 'rc'], ['forge.v6.planning', 'plan']]);
  const store = {
    available: true,
    get: async (k) => (held.has(k) ? held.get(k) : null),
    set: async (k, v) => { if (setFails) throw new Error('refused'); events.push('set:' + k); held.set(k, setLies && k.startsWith('forge.unreadable') ? 'garbled' : String(v)); },
    keys: async () => Array.from(held.keys()),
  };
  const els = { restored: { hidden: true, spans: {}, querySelector(s) { const k = /data-i18n="([^"]+)"/.exec(s)[1]; return (this.spans[k] ||= { textContent: '', setAttribute() {} }); } } };
  const log = { gate: 0, events, held };
  const ls = new Map();
  // A browser that has saved before: these tests are about what the boot does once the database opens, and a first visit
  // now opens nothing at all (tests/persistence/boot-lazy.test.js holds that side).
  ls.set('forge.savedOnce', '1700000000000');
  const win = {
    setTimeout: (f, ms) => (ms > 2000 ? 0 : setTimeout(f, ms)),
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { readyState: 'complete', getElementById: (id) => els[id] || null, createElement: () => ({ setAttribute() {} }) },
    indexedDB: null, // the app's own copy has no files
    console: { warn() {}, log() {} },
    ForgeOpenRestoreGate: () => { log.gate++; events.push('gate'); },
    Forge: { storage: { flushPendingMirror: () => events.push('mirror'), dropPendingMirror: () => events.push('drop') } },
    ForgeToolRuntime: { shellLang: () => lang, shellT: (l, k, p) => (SHELL_STRINGS[l][k] || k).replace(/\{(\w+)\}/g, (_, n) => p[n]) },
    ForgeV6Persistence: {
      openDatabase: () => new Promise(() => {}),
      openKeyStore: async () => store,
      IMPORT_MARKER_KEY: 'm',
      readMarker: () => ({ checksums: Object.fromEntries(FIVE.map((k) => [k, 'x'])), at: 5 }),
      parseMarker: (t) => ({ checksums: Object.fromEntries(FIVE.map((k) => [k, 'x'])), at: 5 }),
      sweepStage: async () => ({ swept: 0, reason: null }),
      verifyStore: async () => ({ ok: true }),
      copyTime: () => 't',
      materialise,
    },
  };
  win.window = win;
  vm.runInNewContext(SRC, win);
  return { els, log, win };
}
const settle = () => new Promise((r) => setTimeout(r, 60));

for (const lang of ['ar', 'en']) {
  for (const [name, materialise] of [
    ['read fails', async () => ({ materialised: false, reason: 'store-read-failed', keys: [], at: null })],
    ['not text', async () => ({ materialised: false, reason: 'store-not-text', keys: [], at: null })],
    ['mismatch', async () => ({ materialised: false, reason: 'store-mismatch', keys: [], at: null })],
    ['throws', async () => { throw new Error('boom'); }],
  ]) {
    test(`boot (${lang}): a saved copy that cannot be opened, with the app's own copy empty, is SAID (${name})`, async () => {
      const { els, log } = run({ materialise, lang });
      await settle();
      assert.equal(log.gate, 1, 'the gate opened');
      assert.equal(els.restored.hidden, false, 'a sentence is shown');
      const title = els.restored.spans['shell.restored']?.textContent;
      const hint = els.restored.spans['shell.restored.hint']?.textContent;
      assert.equal(title, SHELL_STRINGS[lang]['shell.restored.unreadable']);
      assert.equal(hint, SHELL_STRINGS[lang]['shell.restored.unreadable.hint'], 'the copy was set aside, so the banner says where');
      assert.ok(title && hint, 'both lines have words');
    });
  }
}
test('boot: when the saved copy is simply not newer or in sync, no unreadable sentence is shown', async () => {
  const { els } = run({ materialise: async () => ({ materialised: false, reason: 'in-sync', keys: [], at: null }) });
  await settle();
  assert.equal(els.restored.hidden, true);
});

for (const lang of ['ar', 'en']) {
  test(`boot (${lang}): the unreadable copy is set aside under another key BEFORE the gate opens or the pending mirror can overwrite it`, async () => {
    const { log, els } = run({ materialise: async () => ({ materialised: false, reason: 'store-mismatch', keys: [], at: null }), lang });
    await settle();
    const aside = [...log.held.keys()].filter((k) => k.startsWith('forge.unreadable.'));
    for (const k of FIVE) assert.equal(log.held.get('forge.unreadable.' + k), log.held.get(k), `${k} is set aside, byte for byte`);
    assert.ok(aside.length >= 6, 'every key the marker names, plus the work keys: ' + aside.join());
    assert.equal(log.held.get(aside.find((k) => k.includes('forge.files'))), '{"a.js":"1"}', 'the very bytes, not a summary');
    assert.equal(log.held.get('forge.files'), '{"a.js":"1"}', 'the original is left where it was');
    const firstSet = log.events.findIndex((e) => e.startsWith('set:forge.unreadable.'));
    assert.ok(firstSet >= 0);
    for (const later of ['gate', 'mirror']) { const i = log.events.indexOf(later); assert.ok(i === -1 || i > firstSet, `${later} came before the copy was set aside: ${log.events}`); }
    assert.equal(els.restored.spans['shell.restored.hint'].textContent, SHELL_STRINGS[lang]['shell.restored.unreadable.hint']);
    assert.equal(/unreadable copy|غير مقروءة|forge\./.test(els.restored.spans['shell.restored.hint'].textContent), false, 'no label and no location: nothing in the product can reach it');
  });
  test(`boot (${lang}): when the copy cannot be set aside the banner does NOT promise it is kept`, async () => {
    const { els } = run({ materialise: async () => ({ materialised: false, reason: 'store-mismatch', keys: [], at: null }), lang, setFails: true });
    await settle();
    assert.equal(els.restored.spans['shell.restored.hint'].textContent, SHELL_STRINGS[lang]['shell.restored.unreadable.hint.notkept']);
  });
}

test('boot: a set-aside that does not read back the same bytes is NOT promised as kept', async () => {
  const { els } = run({ materialise: async () => ({ materialised: false, reason: 'store-mismatch', keys: [], at: null }), setLies: true });
  await settle();
  assert.equal(els.restored.spans['shell.restored.hint'].textContent, SHELL_STRINGS.ar['shell.restored.unreadable.hint.notkept']);
});
