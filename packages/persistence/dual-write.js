// @ts-check
// P8 slice 3: the three keys the facade cannot reach, kept in step during the transition.
//
// `forge.mem`, `forge.brains.registry.checksums` and `forge.v6.planning` each have a reader that does not go through the facade
// (a raw `localStorage` read, `J()/S()`, `writeText`, or an injected store). Moving them into the repository without keeping the
// raw write would give one switch two sources of truth, so during the window the raw write stays and the repository is kept in
// step with it.
//
// Which side wins, stated plainly: **the raw key is authoritative during the transition**, because the readers that exist are
// the raw ones. Every write through this writer lands on both. A raw write made by someone else is carried into the repository
// the next time it is read, so a V5 path that writes the key is never invisible to the store. When the window closes and the
// readers have moved, the repository becomes the authority and this module goes.
import { DUAL_WRITTEN } from './import-v5.js';

const ALLOWED = new Set(DUAL_WRITTEN);

function assertDual(key) {
  if (!ALLOWED.has(key)) throw new Error(`dual-write: "${key}" is not a dual-written key (allowed: ${DUAL_WRITTEN.join(', ')})`);
}

/**
 * @param {{ raw: { getItem: Function, setItem: Function, removeItem: Function }, store: { getItem: Function, setItem: Function, removeItem: Function } }} options
 */
export function createDualWriter(options) {
  const { raw, store } = options;
  if (!raw || typeof raw.setItem !== 'function') throw new Error('dual-write: a raw storage is required');
  if (!store || typeof store.setItem !== 'function') throw new Error('dual-write: a repository store is required');

  /**
   * Write both. The raw write happens first, because the readers that exist are raw: if the repository then fails, the V5 path
   * still sees the new value and the result says so rather than claiming both landed.
   */
  let divergences = 0;
  let lastDivergence = null;

  /** How often the two sides disagreed and the read repaired it. A repair that keeps happening is the state worth seeing. */
  function stats() {
    return { divergences, last: lastDivergence };
  }

  function write(key, value) {
    assertDual(key);
    const text = String(value);
    raw.setItem(key, text);
    try {
      store.setItem(key, text);
      return { key, ok: true, raw: true, store: true };
    } catch (err) {
      return { key, ok: false, raw: true, store: false, error: String((err && err.message) || err) };
    }
  }

  /**
   * Read, and carry a raw write into the repository. The repository is repaired rather than trusted here, so a write made through
   * a V5 path is visible to the store on the next read instead of only after an import.
   */
  function read(key) {
    assertDual(key);
    const rawValue = raw.getItem(key);
    const stored = store.getItem(key);
    if (rawValue === null || rawValue === undefined) return stored === null || stored === undefined ? null : String(stored);
    const text = String(rawValue);
    if (stored === null || stored === undefined || String(stored) !== text) {
      // A repair that cannot be made is recorded and the value we hold is returned: the caller asked for the value, and the
      // divergence is a fact about the two sides rather than a reason to hand back nothing.
      divergences += 1;
      try { store.setItem(key, text); } catch (err) { lastDivergence = { key, error: String((err && err.message) || err), at: Date.now() }; }
    }
    return text;
  }

  /** Remove both, with the same partial-result shape as write: a repository failure is reported, not thrown after the raw side
   *  has already gone. */
  function remove(key) {
    assertDual(key);
    raw.removeItem(key);
    try {
      store.removeItem(key);
      return { key, ok: true, raw: true, store: true };
    } catch (err) {
      return { key, ok: false, raw: true, store: false, error: String((err && err.message) || err) };
    }
  }

  return { write, read, remove, keys: [...DUAL_WRITTEN], stats };
}
