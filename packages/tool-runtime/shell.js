// The shell's code: the string lookup, the header and status line, the second-instance and storage notices, and the import
// refusal. The words themselves are in ./shell-strings.js, and this file re-exports the table so every existing importer of
// shell.js keeps working without knowing it moved.

import { fromTable, LANGS, DEFAULT_LANG, readLang } from './strings.js';
import { SHELL_STRINGS } from './shell-strings.js';

export { SHELL_STRINGS };

/** Every key in both languages, sorted. */
export function shellKeys() {
  return Object.freeze(Object.keys(SHELL_STRINGS[DEFAULT_LANG]).sort());
}

/**
 * One shell string, formatted by the same code the panel's table uses. An unknown key throws, for the same reason: a key echoed
 * to a person hides the bug.
 * @param {string} lang @param {string} key @param {Record<string, unknown>} [params] @returns {string}
 */
export function shellT(lang, key, params) {
  return fromTable(SHELL_STRINGS, lang, key, params);
}

/**
 * Draw the shell in `lang`: every element carrying `data-i18n` gets the table's text, `data-i18n-placeholder` its placeholder and
 * `data-i18n-title` its title, and the document's own language attribute follows. The text already in the page is the English
 * sentence a page without this script still reads; once this runs, the table is the only source.
 *
 * `dir` is deliberately NOT touched: the shell's layout is left-to-right today, and mirroring the whole app is a layout change,
 * not a strings change. Arabic text inside a left-to-right page still reads correctly, because each run has its own direction.
 * @param {any} doc @param {string} [lang] @returns {{lang: string, filled: number}}
 */
export function applyShell(doc, lang) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.querySelectorAll !== 'function') throw new Error('shell: a document is required');
  const lg = LANGS.includes(String(lang)) ? String(lang) : DEFAULT_LANG;
  let filled = 0;
  const setText = (node, key) => {
    if (!node) return;
    const text = shellT(lg, key);
    if (node.textContent !== text) node.textContent = text;
    filled += 1;
  };
  for (const node of d.querySelectorAll('[data-i18n]')) setText(node, node.getAttribute('data-i18n'));
  for (const node of d.querySelectorAll('[data-i18n-placeholder]')) {
    if (typeof node.setAttribute === 'function') node.setAttribute('placeholder', shellT(lg, node.getAttribute('data-i18n-placeholder')));
    filled += 1;
  }
  for (const node of d.querySelectorAll('[data-i18n-title]')) {
    if (typeof node.setAttribute === 'function') node.setAttribute('title', shellT(lg, node.getAttribute('data-i18n-title')));
    filled += 1;
  }
  const root = d.documentElement;
  if (root && typeof root.setAttribute === 'function' && root.getAttribute('lang') !== lg) root.setAttribute('lang', lg);
  try { d.title = shellT(lg, 'shell.title'); } catch { /* a document without a title is not an error */ }
  return Object.freeze({ lang: lg, filled });
}

/**
 * Show or hide the second-instance state in the shell. The text comes from the table, so a language change repaints it like
 * every other shell string; this function only owns the visibility and the honest naming of the state.
 * @param {any} doc @param {boolean} on @returns {{visible: boolean}}
 */
export function showSecondInstance(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('second-instance');
  if (!node) throw new Error('shell: the second-instance node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'read-only' : 'clear');
  return Object.freeze({ visible });
}

/** The storage-is-too-small state: the database cannot take the image, so nothing claims durability and the file is the copy. */
export function showStorageTooSmall(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('storage-too-small');
  if (!node) throw new Error('shell: the storage-too-small node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'too-small' : 'clear');
  return Object.freeze({ visible });
}

/** The failed-flush state: the last write did not reach storage. Shown while it is true, cleared when a flush succeeds. */
export function showFlushFailed(doc, on) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('flush-failed');
  if (!node) throw new Error('shell: the flush-failed node is not in the page');
  const visible = !!on;
  if (visible) node.removeAttribute('hidden');
  else node.setAttribute('hidden', '');
  node.setAttribute('data-state', visible ? 'failed' : 'clear');
  return Object.freeze({ visible });
}

/**
 * The import gate's state, shown on open and cleared when a later open is clean. Two conditions share the node because they are
 * one situation to a user - the import did not finish - and differ in what they must say: a rollback that could not run (the
 * project may be part new) and a copy that stopped part way (the project is part new). A throw inside the gate is the same
 * banner: nobody has explained the store, so it is named rather than passed.
 */
export function showImportBlocked(doc, kind) {
  const d = doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!d || typeof d.getElementById !== 'function') throw new Error('shell: a document is required');
  const node = d.getElementById('import-blocked');
  if (!node) throw new Error('shell: the import-blocked node is not in the page');
  const visible = !!kind;
  if (!visible) {
    node.setAttribute('hidden', '');
    node.setAttribute('data-state', 'clear');
    return Object.freeze({ visible: false, kind: null });
  }
  const staged = kind === 'blocked-staged';
  const textKey = staged ? 'shell.importStaged' : 'shell.importBlocked';
  const hintKey = staged ? 'shell.importStaged.hint' : 'shell.importBlocked.hint';
  // The language comes from storage, and this banner exists precisely for the case where storage is the thing that broke: a store
  // that throws on read must not be able to leave the banner blank.
  let lang = DEFAULT_LANG;
  try { lang = readLang(typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null); } catch { lang = DEFAULT_LANG; }
  const line = node.querySelector('[data-i18n]');
  const hint = node.querySelector('.hint');
  if (line) { line.setAttribute('data-i18n', textKey); line.textContent = shellT(lang, textKey); }
  if (hint) { hint.setAttribute('data-i18n', hintKey); hint.textContent = shellT(lang, hintKey); }
  node.removeAttribute('hidden');
  node.setAttribute('data-state', kind);
  return Object.freeze({ visible: true, kind });
}

/** The language the page is set to, read from the one stored key. */
export function shellLang(store) {
  return readLang(store);
}

// The local-model sentences are built in local-model-status.js (it reads this table through shellT); re-exported so the page's root has one surface.
export { describeLocalModel, localModelSentence, isLightModel, pickDefaultModel, defaultModelNote, LIGHT_TAG, LARGE_TAG } from './local-model-status.js';
export { defaultEndpoints, localIsOptional, CLOUD_FIRST, LOCAL_KIND } from './provider-defaults.js';
// The review line the app may show after the second-opinion reviewer asks for no changes. Re-exported here so the page
// reaches it the same way it reaches the local-model sentences, and so the export guard above can see it.
export { reviewNoChangeLine } from './review-line.js';
export { localFailureLine, localFailureReason, localFailureNext } from './local-failure-line.js';
