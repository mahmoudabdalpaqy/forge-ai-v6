// @ts-check
// The kept-aside copy of a project that could not be opened. When a saved copy is found and cannot be opened, the boot copies
// every work key to `forge.unreadable.<key>` and reads each one back (core/forge-persistence-boot.js, setAsideUnreadable). That
// keeps the work from being overwritten, and until this module nothing read it: the person was told a copy was kept and had no
// way to reach it. This is the reading half and the one action that cannot lose anything: show what is kept, and save it as a
// file. It never writes to the store, never deletes a kept key, and never touches the live project.
import { sizeText } from './fold-launcher.js';
import { shellT } from '../tool-runtime/shell.js';

/** The name the boot sets a kept key under. A key is a copy only when something follows the dot. */
export const KEPT_PREFIX = 'forge.unreadable.';

/** Bytes of a string as the store holds it: UTF-8, counted by code point so no browser global is needed. */
function byteLength(text) {
  let n = 0;
  for (const ch of String(text)) {
    const cp = ch.codePointAt(0) || 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * Every kept copy in the store, with its text. A store that cannot be read is `available: false` with the reason: an empty
 * list and an unreadable store must never read the same, or a person with a kept copy would be told there is none.
 * @param {{ available?: boolean, keys?: Function, get?: Function } | null} store
 * @returns {Promise<{available: boolean, why: string|null, keys: {name: string, text: string, bytes: number}[], total: number}>}
 */
export async function readKeptCopy(store) {
  const none = (why) => ({ available: false, why, keys: [], total: 0 });
  if (!store || store.available !== true || typeof store.keys !== 'function' || typeof store.get !== 'function') return none('no-store');
  let names;
  try { names = await store.keys(); } catch { return none('read-failed'); }
  const mine = (Array.isArray(names) ? names : [])
    .filter((k) => typeof k === 'string' && k.startsWith(KEPT_PREFIX) && k.length > KEPT_PREFIX.length)
    .sort();
  const keys = [];
  let total = 0;
  for (const name of mine) {
    let text;
    try { text = await store.get(name); } catch { return none('read-failed'); }
    if (typeof text !== 'string') continue; // nothing was kept under that name
    const bytes = byteLength(text);
    keys.push({ name, text, bytes });
    total += bytes;
  }
  return { available: true, why: null, keys, total };
}

/**
 * The file a person gets. Same shape as the import panel's backup (`app`, `kind`, `keys`) so one reader can take both, and the
 * keys are the raw text exactly as the store held it.
 * @param {{keys: {name: string, text: string}[]}} copy @param {string} at an ISO time
 */
export function keptCopyPayload(copy, at) {
  /** @type {Record<string, string>} */
  const keys = {};
  for (const k of (copy && copy.keys) || []) keys[k.name] = k.text;
  return JSON.stringify({ app: 'forge', kind: 'kept-copy', at: String(at), keys }, null, 2);
}

/**
 * The panel: one title, one line saying what is kept and how big it is, and one button that saves it. With nothing kept the
 * host is hidden and nothing is drawn, so a person who never hit an unreadable copy sees no change at all.
 * @param {{doc: any, root: any, store: any | (() => any), lang?: string | (() => string), now?: () => Date}} input
 * @returns {{draw: () => Promise<any>}}
 */
export function mountKeptCopyPanel(input) {
  const { doc, root } = input;
  // The store is read at every draw, not held: the boot publishes it when the key store opens, which can be after this panel is
  // mounted, and it is replaced when the step switch swaps stores.
  const storeNow = () => (typeof input.store === 'function' ? input.store() : input.store);
  const lang = () => ((typeof input.lang === 'function' ? input.lang() : input.lang) === 'en' ? 'en' : 'ar');
  const now = typeof input.now === 'function' ? input.now : () => new Date();
  const say = (key, params) => { try { return shellT(lang(), key, params); } catch { return ''; } };
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    node.setAttribute('dir', 'auto');
    node.textContent = text;
    return node;
  };
  const hide = () => {
    root.hidden = true;
    root.setAttribute('data-kept-copy', 'none');
    if (typeof root.replaceChildren === 'function') root.replaceChildren();
  };

  async function draw(resultSentence) {
    const copy = await readKeptCopy(storeNow());
    // A store that cannot be read right now is not "nothing kept": the fold panel already says what is wrong with the store,
    // so this surface stays out of the way rather than telling a second, worse story.
    if (!copy.available || !copy.keys.length) { hide(); return copy; }
    const nodes = [
      el('p', 'kept-title', say('shell.keptcopy.title')),
      el('p', 'kept-line', say('shell.keptcopy.line', { n: copy.keys.length, size: sizeText(lang(), copy.total) })),
    ];
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'kept-save';
    button.textContent = say('shell.keptcopy.save');
    let busy = false;
    button.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      button.disabled = true;
      let said = '';
      try {
        const fresh = await readKeptCopy(storeNow());
        if (!fresh.available || !fresh.keys.length) throw new Error('gone');
        const text = keptCopyPayload(fresh, now().toISOString());
        const view = doc.defaultView;
        const blob = new view.Blob([text], { type: 'application/json' });
        const url = view.URL.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = 'forge-kept-copy-' + now().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
        doc.body.appendChild(a);
        a.click();
        doc.body.removeChild(a);
        try { view.URL.revokeObjectURL(url); } catch { /* nothing to revoke */ }
        said = say('shell.keptcopy.saved');
      } catch {
        said = say('shell.keptcopy.failed');
      }
      busy = false;
      button.disabled = false;
      await draw(said);
    });
    nodes.push(button);
    if (resultSentence) nodes.push(el('p', 'kept-result', resultSentence));
    root.hidden = false;
    root.setAttribute('data-kept-copy', 'on');
    if (typeof root.replaceChildren === 'function') root.replaceChildren(...nodes);
    else { root.textContent = ''; for (const n of nodes) root.appendChild(n); }
    return copy;
  }

  return { draw };
}
