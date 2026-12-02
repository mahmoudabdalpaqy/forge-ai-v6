// @ts-check
// Where the project is read from, as one decision for the whole page.
//
// The rule the slice is built on: the app must never render an empty or partial project, and it must never assemble one from two
// copies. So the side is decided once, for the page, by verifying the store against the copy the app has always used:
//
//   the switch is off                                   -> raw
//   there is no marker, or it does not parse            -> raw
//   the marker names a key raw does not hold            -> raw  (the marker describes a different project)
//   any key's value in the store does not match the marker's checksum -> raw
//   any key cannot be read inside the timeout           -> raw
//   otherwise                                           -> store
//
// The marker is written by a completed import and by nothing else, and it is compared with raw rather than trusted on its own, so an
// edit after the import closes the door again instead of serving yesterday's value.

import { checksumOf, CARRIED_KEYS } from './import-v5.js';
import { PREFIX_STATE } from './ownership.js';

export const READ_SIDE = Object.freeze({ RAW: 'localStorage', STORE: 'store' });

/**
 * Whether the app's reads actually go through this decision yet. They do not: the app reads its keys straight from localStorage in a
 * dozen places, and until those go through one accessor, a line saying "read from the new copy" would be a statement about a
 * mechanism that is not there. So the decision can verify the store and still answer the old side, and it says why.
 */
export const READS_ROUTED = false;

/** The door. Written after the last carried key and its checksum verify; deleted by nothing in this slice. */
export const IMPORT_MARKER_KEY = 'forge.import.done';

/** The stored preference. Absent means the old side, which is where the project is today. */
export const READ_SIDE_KEY = 'forge.v6.readSide';

export const TIMEOUTS = Object.freeze({ openMs: 2000, getMs: 1000 });

/** Resolve with the promise's value, or with `fallback` when it does not settle in time. Never throws, never hangs. */
export function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => { timer = globalThis.setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).catch(() => fallback), timeout]).finally(() => globalThis.clearTimeout(timer));
}

/** Is the switch on? Only the exact word 'new' turns it on. */
export function readSwitch(storage) {
  try { return storage && typeof storage.getItem === 'function' ? storage.getItem(READ_SIDE_KEY) === 'new' : false; } catch { return false; }
}

/** Store the preference. False when it could not be stored, so the caller can say the switch did not take. */
export function setSwitch(storage, on) {
  try { storage.setItem(READ_SIDE_KEY, on ? 'new' : 'old'); return true; } catch { return false; }
}

/** The marker, or null when there is none or it does not describe a set of keys with checksums. */
export function readMarker(storage) {
  let raw;
  try { raw = storage && typeof storage.getItem === 'function' ? storage.getItem(IMPORT_MARKER_KEY) : null; } catch { return null; }
  return parseMarker(raw);
}

/**
 * The marker's own validation, on text: the localStorage copy and the copy the store holds are read by the same rule.
 * @param {any} raw
 */
export function parseMarker(raw) {
  if (typeof raw !== 'string' || raw === '') return null;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  if (!Array.isArray(parsed.keys) || !parsed.checksums || typeof parsed.checksums !== 'object') return null;
  if (parsed.keys.length === 0) return null;
  for (const key of parsed.keys) {
    if (typeof key !== 'string' || typeof parsed.checksums[key] !== 'string' || parsed.checksums[key] === '') return null;
  }
  return { at: parsed.at || null, keys: parsed.keys.slice(), checksums: { ...parsed.checksums } };
}

/**
 * Verify the store against raw. One answer for the whole page: a single key that cannot be verified sends the page to raw.
 * @param {{ storage: any, store: any, marker: any }} options
 */
export async function verifyStore(options) {
  const { storage, store, marker } = options;
  if (!store || store.available !== true) return { ok: false, reason: 'store-unavailable' };
  if (!marker) return { ok: false, reason: 'no-marker' };
  // The marker's own list is not the whole question: a carried key that raw has gained since the import must send the page to raw,
  // because the store cannot hold it and it would read blank.
  for (const key of CARRIED_KEYS) {
    let present;
    try { present = storage.getItem(key); } catch { return { ok: false, reason: 'raw-unreadable', key }; }
    if (present !== null && present !== undefined && !marker.keys.includes(key)) return { ok: false, reason: 'raw-has-new-key', key };
  }
  // A family is not a name, so walking the carried keys by name cannot see it: a key raw gained under a prefix the import covers
  // would read blank from the store. The families are enumerated here for the same reason planImport enumerates them.
  for (const prefix of Object.keys(PREFIX_STATE)) {
    let present = null;
    try {
      if (typeof storage.keys === 'function') {
        const all = storage.keys();
        if (Array.isArray(all)) present = all.filter((k) => typeof k === 'string' && k.startsWith(prefix));
      } else if (typeof storage.key === 'function' && typeof storage.length === 'number') {
        present = [];
        for (let i = 0; i < storage.length; i += 1) { const k = storage.key(i); if (typeof k === 'string' && k.startsWith(prefix)) present.push(k); }
      }
    } catch { present = null; }
    if (present === null) return { ok: false, reason: 'family-not-enumerated', key: prefix };
    for (const key of present) {
      if (!marker.keys.includes(key)) return { ok: false, reason: 'raw-has-family-key', key };
    }
  }
  // All or nothing on the raw side. Every marker key present is the ordinary case and is verified three-way. Every one missing is the
  // case the store exists for - the project was wiped - and is verified two-way against the marker, because there is no raw value to
  // disagree with. Some present and some missing is a half-wiped state nobody should guess about, so it reads raw.
  // "Gone" is judged on the keys a person's work lives in, not on every carried key: the app writes its own defaults for a few of
  // them the moment it opens, so a wiped project is never literally empty by the time anyone looks. The project is gone when none of
  // the anchors the marker names is in raw; any anchor still there means raw holds work, and the half-wiped rule applies.
  const ANCHORS = ['forge.files', 'forge.cfg'].filter((k) => marker.keys.includes(k));
  let present = 0;
  let anchorsPresent = 0;
  for (const key of marker.keys) {
    let rawValue;
    try { rawValue = storage.getItem(key); } catch { return { ok: false, reason: 'raw-unreadable', key }; }
    if (rawValue !== null && rawValue !== undefined) { present += 1; if (ANCHORS.includes(key)) anchorsPresent += 1; }
  }
  const restoring = ANCHORS.length > 0 ? anchorsPresent === 0 : present === 0;
  if (!restoring && present < marker.keys.length) return { ok: false, reason: 'raw-partial' };

  for (const key of marker.keys) {
    let rawValue;
    try { rawValue = storage.getItem(key); } catch { return { ok: false, reason: 'raw-unreadable', key }; }
    if (!restoring && checksumOf(String(rawValue)) !== marker.checksums[key]) return { ok: false, reason: 'marker-stale', key };
    // Three-way agreement: the marker, the value raw holds now, and the value read back out of the store all have to be the same
    // bytes. Two out of three is how a store corrupted while raw sat untouched would open a door onto the wrong project.
    let pending;
    try { pending = store.get(key); } catch { return { ok: false, reason: 'store-threw', key }; }
    const stored = await withTimeout(pending, TIMEOUTS.getMs, undefined);
    if (stored === undefined) return { ok: false, reason: 'store-timeout', key };
    if (stored === null || stored === undefined) return { ok: false, reason: 'store-missing-key', key };
    if (typeof stored !== 'string') return { ok: false, reason: 'store-not-text', key };
    if (checksumOf(stored) !== marker.checksums[key]) return { ok: false, reason: 'store-mismatch', key };
  }
  return { ok: true, reason: restoring ? 'restore' : 'verified' };
}

/**
 * The one decision. Everything uncertain lands on raw, and the reason is carried out so Settings can say which side is in use and why.
 * `demoted` is a side that failed while this page was open: reads stay on raw for the rest of the session, which is stable, rather
 * than being re-decided per write, which oscillates.
 * @param {{ switchOn?: boolean, verification?: { ok: boolean, reason: string }, demoted?: string | null }} input
 */
export function chooseReadSide(input = {}) {
  if (input.demoted) return { side: READ_SIDE.RAW, reason: `demoted-${input.demoted}`, demoted: true };
  if (input.switchOn !== true) return { side: READ_SIDE.RAW, reason: 'switch-off' };
  const v = input.verification || { ok: false, reason: 'not-verified' };
  if (!v.ok) return { side: READ_SIDE.RAW, reason: v.reason || 'not-verified' };
  if (!READS_ROUTED) return { side: READ_SIDE.RAW, reason: 'reads-not-routed' };
  return { side: READ_SIDE.STORE, reason: 'verified' };
}

/**
 * Write the marker a completed import leaves behind. Only an import calls this, and only after every key has been read back and
 * matched; a read never writes it.
 * @param {{ setItem: (key: string, value: string) => void }} storage
 * @param {{ keys: string[], checksums: Record<string, string>, at?: number }} marker
 */
export function writeMarker(storage, marker) {
  const at = typeof marker.at === 'number' ? marker.at : Date.now();
  const payload = JSON.stringify({ at, keys: marker.keys.slice().sort(), checksums: { ...marker.checksums } });
  storage.setItem(IMPORT_MARKER_KEY, payload);
  return payload;
}
