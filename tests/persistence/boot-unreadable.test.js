// A saved copy exists but cannot be opened, and the app's own copy is empty: the gate used to just open on an empty app.
// The boot script is run for real in a vm window with fakes for the persistence module, the key store and the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { SHELL_STRINGS } from '../../packages/tool-runtime/shell.js';

const SRC = readFileSync('core/forge-persistence-boot.js', 'utf8');

function run({ materialise, lang = 'ar' }) {
  const store = { available: true, get: async () => 'x', keys: async () => [] };
  const els = { restored: { hidden: true, spans: {}, querySelector(s) { const k = /data-i18n="([^"]+)"/.exec(s)[1]; return (this.spans[k] ||= { textContent: '', setAttribute() {} }); } } };
  const log = { gate: 0 };
  const ls = new Map();
  const win = {
    setTimeout: (f, ms) => (ms > 2000 ? 0 : setTimeout(f, ms)),
    localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {} },
    document: { readyState: 'complete', getElementById: (id) => els[id] || null, createElement: () => ({ setAttribute() {} }) },
    indexedDB: null, // the app's own copy has no files
    console: { warn() {}, log() {} },
    ForgeOpenRestoreGate: () => { log.gate++; },
    ForgeToolRuntime: { shellLang: () => lang, shellT: (l, k, p) => (SHELL_STRINGS[l][k] || k).replace(/\{(\w+)\}/g, (_, n) => p[n]) },
    ForgeV6Persistence: {
      openDatabase: () => new Promise(() => {}),
      openKeyStore: async () => store,
      IMPORT_MARKER_KEY: 'm',
      readMarker: () => ({ checksums: {}, at: 5 }),
      parseMarker: (t) => ({ checksums: {}, at: 5 }),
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
      assert.equal(hint, SHELL_STRINGS[lang]['shell.restored.unreadable.hint']);
      assert.ok(title && hint, 'both lines have words');
    });
  }
}
test('boot: when the saved copy is simply not newer or in sync, no unreadable sentence is shown', async () => {
  const { els } = run({ materialise: async () => ({ materialised: false, reason: 'in-sync', keys: [], at: null }) });
  await settle();
  assert.equal(els.restored.hidden, true);
});
