// @ts-check
// P8: the way back. When a saved copy could not be opened, the boot copied every work key to `forge.unreadable.<key>` and read
// each one back (core/forge-persistence-boot.js, setAsideUnreadable). `kept-copy.js` shows what was kept and saves it to a
// file; this module is the other half, the one that puts the work back where the app reads it.
//
// What it writes and where. The app opens its project from its own copy (`localStorage`), and the durable key store holds the
// same keys for the next open to materialise from. A restore that wrote only one of the two would either look restored and be
// gone after a reload, or sit safely in a store the page never reads. So a key goes back to both, and each side is read back
// and compared byte for byte before the restore claims it.
//
// The rules that keep a restore from becoming the second accident:
//   1. No confirmation, no write. `planRestore` never writes; `restoreKeptCopy` refuses without `confirm: true`, which is the
//      person's second press, not a default.
//   2. Nothing is overwritten by default. A key that is missing is filled. A key whose live text differs is left exactly as it
//      is unless the person asks for replacement, and then the live text is kept aside first and read back before it is
//      replaced. A keep-aside that does not verify stops that key rather than losing what is there.
//   3. A kept copy is never deleted, not by a successful restore and not by a failed one. Restoring is additive on purpose.
//   4. A key whose name does not resolve to a project key is reported, never guessed at: the person can still save it to a file.
//   5. Partial is said out loud. `complete` is true only when every key that was meant to be written was read back with the
//      exact text; otherwise the result names the keys that failed.
import { KEPT_PREFIX } from './kept-copy.js';

/** The three keys the app's own copy brings back by itself, and the three the boot always sets aside. */
export const WORK_KEYS = Object.freeze(['forge.files', 'forge.hist', 'forge.mem']);

/** A kept name that collided carries the time it was kept, after a dot: `forge.unreadable.forge.files.1765000000000`. */
const STAMP = /\.(\d{10,})$/;

/**
 * The project key a kept name was taken from, or null when the name does not say. The copy is always of a key this app writes,
 * so a target is a `forge.` key; anything else is reported rather than written to a key nobody can name.
 * @param {string} name
 * @returns {string | null}
 */
export function restoreTarget(name) {
  if (typeof name !== 'string' || !name.startsWith(KEPT_PREFIX)) return null;
  const rest = name.slice(KEPT_PREFIX.length);
  if (!rest) return null;
  const stamped = STAMP.exec(rest);
  const base = stamped ? rest.slice(0, stamped.index) : rest;
  return base.startsWith('forge.') && base.length > 'forge.'.length ? base : null;
}

/** The name a value already in place is kept under before a restore replaces it. It resolves to no target of its own. */
export function beforeRestoreName(key, at) {
  return KEPT_PREFIX + 'before-restore.' + key + '.' + String(at);
}

const same = (a, b) => a === b;

/**
 * What a restore would do, without doing any of it.
 * @param {{ store: any, raw?: any }} input `store` is the durable key store, `raw` the app's own copy (localStorage-shaped).
 * @returns {Promise<{available: boolean, why: string|null, entries: {name: string, target: string|null, state: string, bytes: number, text: string}[], counts: {missing: number, same: number, differs: number, unknown: number, total: number}}>}
 */
export async function planRestore(input) {
  const store = input && input.store;
  const raw = input && input.raw;
  const canRaw = !!(raw && typeof raw.setItem === 'function' && typeof raw.getItem === 'function');
  const none = (why) => ({ available: false, why, entries: [], counts: { missing: 0, same: 0, differs: 0, unknown: 0, total: 0 } });
  if (!store || store.available !== true || typeof store.keys !== 'function' || typeof store.get !== 'function') return none('no-store');
  let names;
  try { names = await store.keys(); } catch { return none('read-failed'); }
  const mine = (Array.isArray(names) ? names : [])
    .filter((k) => typeof k === 'string' && k.startsWith(KEPT_PREFIX) && k.length > KEPT_PREFIX.length)
    .sort();
  /** @type {{name: string, target: string|null, state: string, bytes: number, text: string}[]} */
  const entries = [];
  const counts = { missing: 0, same: 0, differs: 0, unknown: 0, total: 0 };
  for (const name of mine) {
    let text;
    try { text = await store.get(name); } catch { return none('read-failed'); }
    if (typeof text !== 'string') continue; // nothing was kept under that name
    const target = restoreTarget(name);
    let state = 'unknown';
    if (target) {
      // The live text is read from both sides: the app's own copy is what the person sees when the page opens, so a difference
      // there is the difference that matters, and the store's copy is what a later open would materialise.
      let live = null;
      let liveRaw = null;
      try { live = await store.get(target); } catch { return none('read-failed'); }
      try { liveRaw = raw && typeof raw.getItem === 'function' ? raw.getItem(target) : null; } catch { liveRaw = null; }
      const hasStore = typeof live === 'string';
      const hasRaw = typeof liveRaw === 'string';
      if (!hasStore && !hasRaw) state = 'missing';
      // Any side that holds something else is a difference the person has to allow. A side that holds nothing is a gap to fill,
      // not a difference: writing the same text into an empty side loses nothing.
      else if ((hasStore && !same(live, text)) || (hasRaw && !same(liveRaw, text))) state = 'differs';
      else if (!hasStore || (canRaw && !hasRaw)) state = 'missing';
      else state = 'same';
    }
    counts[/** @type {'missing'|'same'|'differs'|'unknown'} */ (state)] += 1;
    counts.total += 1;
    entries.push({ name, target, state, bytes: text.length, text });
  }
  return { available: true, why: null, entries, counts };
}

/**
 * Put the kept copies back where the app reads them. Writes to the store and to the app's own copy, reads every write back, and
 * keeps a live value aside before replacing it. Never deletes a kept copy.
 * @param {{ store: any, raw?: any, confirm?: boolean, replace?: boolean, now?: number }} input
 * @returns {Promise<{available: boolean, why: string|null, refused: string|null, wrote: string[], same: string[], skipped: string[], unknown: string[], failed: {key: string, side: string, why: string}[], keptAside: string[], rawWritten: boolean, complete: boolean}>}
 */
export async function restoreKeptCopy(input) {
  const store = input && input.store;
  const raw = input && input.raw;
  const now = typeof input.now === 'number' ? input.now : Date.now();
  const out = {
    available: false, why: null, refused: /** @type {string|null} */ (null),
    wrote: /** @type {string[]} */ ([]), same: /** @type {string[]} */ ([]), skipped: /** @type {string[]} */ ([]),
    unknown: /** @type {string[]} */ ([]), failed: /** @type {{key: string, side: string, why: string}[]} */ ([]),
    keptAside: /** @type {string[]} */ ([]), rawWritten: false, complete: false,
  };
  const plan = await planRestore({ store, raw });
  if (!plan.available) { out.why = plan.why; return out; }
  out.available = true;
  if (input.confirm !== true) { out.refused = 'no-confirm'; return out; }
  const replace = input.replace === true;
  const canRaw = !!(raw && typeof raw.setItem === 'function' && typeof raw.getItem === 'function');
  out.rawWritten = canRaw;

  /** @type {{key: string, text: string}[]} */
  const todo = [];
  for (const entry of plan.entries) {
    if (!entry.target) { out.unknown.push(entry.name); continue; }
    if (entry.state === 'same') { out.same.push(entry.target); continue; }
    if (entry.state === 'differs' && !replace) { out.skipped.push(entry.target); continue; }
    todo.push({ key: entry.target, text: entry.text });
  }
  if (!todo.length) { out.complete = true; return out; }

  // Keep what is there now, before anything replaces it. A key whose live text cannot be kept aside is not replaced: the whole
  // point of this module is that a second accident is not possible through it.
  /** @type {Record<string, string>} */
  const set = {};
  for (const item of todo) {
    let live = null;
    try { live = await store.get(item.key); } catch { live = null; }
    let liveRaw = null;
    if (canRaw) { try { liveRaw = raw.getItem(item.key); } catch { liveRaw = null; } }
    const prior = typeof live === 'string' ? live : typeof liveRaw === 'string' ? liveRaw : null;
    if (prior !== null && prior !== item.text) {
      const name = beforeRestoreName(item.key, now);
      let kept = false;
      try { await store.set(name, prior); kept = (await store.get(name)) === prior; } catch { kept = false; }
      if (!kept) { out.failed.push({ key: item.key, side: 'keep-aside', why: 'not-kept' }); continue; }
      out.keptAside.push(name);
    }
    set[item.key] = item.text;
  }
  const keys = Object.keys(set);
  if (!keys.length) return out;

  // The store side in one step where the store offers one: a restore that lands half way is the state this code exists to avoid.
  let stored = false;
  try {
    if (typeof store.apply === 'function') { await store.apply({ set }); stored = true; }
  } catch { stored = false; }
  if (!stored) {
    for (const key of keys) {
      try { await store.set(key, set[key]); } catch { out.failed.push({ key, side: 'store', why: 'write-failed' }); }
    }
  }

  for (const key of keys) {
    let back = null;
    try { back = await store.get(key); } catch { back = null; }
    if (back !== set[key]) {
      if (!out.failed.some((f) => f.key === key && f.side === 'store')) out.failed.push({ key, side: 'store', why: 'not-verified' });
      continue;
    }
    if (canRaw) {
      try { raw.setItem(key, set[key]); } catch { out.failed.push({ key, side: 'app-copy', why: 'write-failed' }); continue; }
      let rawBack = null;
      try { rawBack = raw.getItem(key); } catch { rawBack = null; }
      if (rawBack !== set[key]) { out.failed.push({ key, side: 'app-copy', why: 'not-verified' }); continue; }
    }
    out.wrote.push(key);
  }
  out.complete = out.wrote.length === keys.length && out.failed.length === 0;
  return out;
}
