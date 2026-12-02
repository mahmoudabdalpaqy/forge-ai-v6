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

/** The door. Written after the last carried key and its checksum verify; deleted by nothing in this slice. */
export const IMPORT_MARKER_KEY = 'forge.import.done';

export const TIMEOUTS = Object.freeze({ openMs: 2000, getMs: 1000 });

/** Resolve with the promise's value, or with `fallback` when it does not settle in time. Never throws, never hangs. */
export function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => { timer = globalThis.setTimeout(() => resolve(fallback), ms); });
  return Promise.race([Promise.resolve(promise).catch(() => fallback), timeout]).finally(() => globalThis.clearTimeout(timer));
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
  // Each key carries the time ITS copy in the store was last confirmed. The project's time is forge.files' own: a later save of some
  // other key says nothing about how old the files in the store are. A marker written before per-key times has one time for all.
  const legacy = typeof parsed.at === 'number' && Number.isFinite(parsed.at) && parsed.at > 0 ? parsed.at : null;
  /** @type {Record<string, number>} */
  const times = {};
  for (const key of parsed.keys) {
    const t = parsed.times && typeof parsed.times === 'object' ? parsed.times[key] : null;
    if (typeof t === 'number' && Number.isFinite(t) && t > 0) times[key] = t;
    else if (legacy !== null) times[key] = legacy;
  }
  const at = parsed.keys.includes('forge.files') ? (times['forge.files'] ?? null) : legacy;
  return { at, times, keys: parsed.keys.slice(), checksums: { ...parsed.checksums } };
}

const ANCHOR_KEYS = ['forge.files', 'forge.cfg'];

/** How much of the marker's project raw still holds. `gone` is the restore condition: none of the anchors the marker names is there. */
function countPresent(storage, marker) {
  const anchors = ANCHOR_KEYS.filter((k) => marker.keys.includes(k));
  let present = 0;
  let anchorsPresent = 0;
  for (const key of marker.keys) {
    let rawValue;
    try { rawValue = storage.getItem(key); } catch { return { error: key, present: 0, gone: false }; }
    if (rawValue !== null && rawValue !== undefined) { present += 1; if (anchors.includes(key)) anchorsPresent += 1; }
  }
  return { present, gone: anchors.length > 0 ? anchorsPresent === 0 : present === 0 };
}

/** True when raw holds none of the anchors the marker names: the project is gone and the store is the only copy. */
export function projectIsGone(storage, marker) {
  if (!marker) return false;
  const counted = countPresent(storage, marker);
  return !counted.error && counted.gone;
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
  const counted = countPresent(storage, marker);
  if (counted.error) return { ok: false, reason: 'raw-unreadable', key: counted.error };
  const present = counted.present;
  const restoring = counted.gone;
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

/** The marker's text, so the store's copy of it can be written in the same step as the keys it describes. @param {{ keys: string[], checksums: Record<string, string>, at?: number, times?: Record<string, number> }} marker */
export function markerPayload(marker) {
  const at = typeof marker.at === 'number' ? marker.at : Date.now();
  /** @type {Record<string, number>} */
  const times = {};
  for (const key of marker.keys) {
    const t = marker.times && marker.times[key];
    times[key] = typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : at;
  }
  return JSON.stringify({ at: marker.keys.includes('forge.files') ? times['forge.files'] : at, times, keys: marker.keys.slice().sort(), checksums: { ...marker.checksums } });
}

/**
 * Write the marker a completed import leaves behind. Only an import calls this, and only after every key has been read back and
 * matched; a read never writes it.
 * @param {{ setItem: (key: string, value: string) => void }} storage
 * @param {{ keys: string[], checksums: Record<string, string>, at?: number, times?: Record<string, number> }} marker
 */
export function writeMarker(storage, marker) {
  const payload = markerPayload(marker);
  storage.setItem(IMPORT_MARKER_KEY, payload);
  return payload;
}
