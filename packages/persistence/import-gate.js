// @ts-check
// P8 slice 3: the per-store outer gate. The import's own recovery decides what state a store is in; this is the caller that makes
// that state reach a person, before anything reads the store, on every open.
//
// The gate is deliberately the first thing that touches the store: an import that could not be finished and could not be undone
// must be named to the user rather than discovered by them later, and nothing may read a store in that state and report it as the
// project. The words are the shell's, in both languages; the layer's own vocabulary ('rollback-unavailable') never reaches a user.
import { recoverImport } from './import-apply.js';

/** The page's own key-value store, adapted to the four calls recovery makes. V5's state lives here, so this is the store an
 *  import from V5 reads and writes. */
export function webStore(storage) {
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
    keys: () => {
      const out = [];
      for (let i = 0; i < storage.length; i += 1) { const k = storage.key(i); if (k !== null && k !== undefined) out.push(k); }
      return out;
    },
  };
}

/**
 * Run the store's import recovery and say whether the app may proceed.
 * @param {{ getItem: Function, setItem: Function, removeItem: Function, length: number, key: Function }} storage
 * @returns {{ ok: boolean, blocked: boolean, kind: string, state: any, divergences: any }}
 */
export function openImportGate(storage, dual) {
  const divergences = dual && typeof dual.stats === 'function' ? dual.stats() : null;
  if (!storage || typeof storage.getItem !== 'function') return { ok: false, blocked: true, kind: 'gate-failed', state: { error: 'no-storage' }, divergences };
  let state;
  try { state = recoverImport(webStore(storage), dual || null); } catch (err) {
    // Recovery that throws is not a reason to lose the page, and it is not a pass either: the store is in a state nobody has
    // explained, so it is named and surfaced like the other blocked states rather than left as a comment.
    return { ok: false, blocked: true, kind: 'gate-failed', state: { error: String((err && err.message) || err) }, divergences };
  }
  // Which of the recovery states this is, so the caller can say it rather than only whether it is blocked.
  const NAMED = { 'rollback-unavailable': 'blocked-rollback', 'staged-damaged': 'blocked-staged' };
  /** @type {string} */
  let kind = 'clean';
  if (state.blocked) kind = NAMED[state.blocked] || 'blocked-rollback';
  else if (state.resumed && state.applied) kind = 'finished';
  else if (state.discarded > 0) kind = 'discarded';
  const blocked = kind === 'blocked-rollback' || kind === 'blocked-staged' || kind === 'gate-failed';
  return { ok: !blocked, blocked, kind, state, divergences };
}
