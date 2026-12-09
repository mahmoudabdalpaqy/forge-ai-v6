// P7 post-10, idea 4, slice 3: the settings surface - the one place a preset is chosen.
// What this proves: the capability the engine's setter requires is minted here and nowhere else, this module owns the stored key,
// and it is the only writer of it. What it does NOT prove: that a person is the one clicking - that is the settings row's job, and
// code already running in the page can always call this module. It stops the data-driven paths, not the page itself.

import { createPresetEngine, createPresetAuthority, readPreset, readDangerousOptOut, PRESET_KEY, DANGER_KEY, DANGER_OPT_OUT } from './preset.js';

/**
 * @param {{store?: {getItem?: Function, setItem?: Function}|null, now?: () => number, journal?: any[]}} [input]
 */
export function createSettingsSurface(input) {
  const i = /** @type {any} */ (input || {});
  const store = i.store || null;
  // The capability lives in this closure: it is not returned, not exported and not reachable from the surface or the engine.
  const authority = createPresetAuthority();
  const engine = createPresetEngine({ preset: readPreset(store), authority, now: i.now, journal: i.journal });
  return Object.freeze({
    key: PRESET_KEY,
    preset: () => engine.preset(),
    /** The engine for whoever has to decide a call. It carries no capability: the setter on it is closed to everyone but us. */
    engine: () => engine,
    journal: () => engine.journal(),
    /**
     * Choose a preset. The stored value is written only after the engine accepted the change, so a refused name cannot leave a
     * store that disagrees with the engine. A store that cannot be written is not fatal for this session (the engine already
     * moved) but the next load reads the old value, which is the fail-closed direction.
     */
    /** Whether the dangerous tools are currently allowed. Read from the store every time, so a change shows up on the next paint. */
    dangerous: () => readDangerousOptOut(store),
    /**
     * Turn the dangerous tools on or off. This is the only writer of that key, and turning it on stores the exact word the
     * decision rule looks for; turning it off removes the key rather than storing "no", so a value nobody wrote on purpose can
     * never read as permission.
     */
    setDangerous(on) {
      const allow = on === true;
      try {
        if (!store || typeof store.setItem !== 'function') return { ok: false, dangerous: readDangerousOptOut(store), why: 'no store' };
        if (allow) store.setItem(DANGER_KEY, DANGER_OPT_OUT);
        else if (typeof store.removeItem === 'function') store.removeItem(DANGER_KEY);
        else store.setItem(DANGER_KEY, '');
      } catch {
        return { ok: false, dangerous: readDangerousOptOut(store), why: 'the store refused the write' };
      }
      return { ok: true, dangerous: readDangerousOptOut(store) };
    },
    set(next) {
      const result = engine.setPreset(next, authority);
      if (!result.ok) return result;
      try {
        if (store && typeof store.setItem === 'function') store.setItem(PRESET_KEY, next);
      } catch { /* next load falls back to what is stored, which is the safe direction */ }
      return result;
    },
  });
}
