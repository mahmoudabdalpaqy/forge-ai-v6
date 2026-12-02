// @ts-check
// The run: what happens when a person presses the check. It writes the carried keys into the store, reads every one of them back, and
// only when all of them come back matching their checksums does it write the marker that lets the app read from there.
//
// The order matters and so does the last step. The marker is written last and only on a full match, so a store that took half the
// keys leaves no marker and the app goes on reading the copy it has always read. Nothing here deletes anything.
import { checksumOf } from './import-v5.js';
import { writeMarker, IMPORT_MARKER_KEY } from './read-source.js';

const timed = (promise) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = globalThis.setTimeout(() => reject(new Error('timeout')), 1000); });
  return Promise.race([promise, limit]).finally(() => globalThis.clearTimeout(timer));
};

/**
 * @param {{ storage: any, store: any, plan: any, now?: number }} options
 * @returns {Promise<{ ok: boolean, reason: string, key?: string, written: number, keys: string[], marker?: string, markerInStore?: boolean }>}
 */
export async function runImport(options) {
  const { storage, store, plan } = options;
  const now = typeof options.now === 'number' ? options.now : Date.now();
  if (!storage || typeof storage.getItem !== 'function') return { ok: false, reason: 'no-raw', written: 0, keys: [] };
  if (!store || store.available !== true) return { ok: false, reason: 'store-unavailable', written: 0, keys: [] };
  if (!plan || !Array.isArray(plan.carried) || plan.carried.length === 0) return { ok: false, reason: 'empty-plan', written: 0, keys: [] };
  // A marker over the carried keys only, with refused keys left out, would verify while the project it describes is missing them.
  if (Array.isArray(plan.refused) && plan.refused.length > 0) return { ok: false, reason: 'refused-keys', written: 0, keys: [] };

  const keys = [];
  const checksums = {};
  let written = 0;
  for (const item of plan.carried) {
    const key = item.key;
    let raw;
    try { raw = storage.getItem(key); } catch { return { ok: false, reason: 'raw-unreadable', key, written, keys }; }
    if (raw === null || raw === undefined) return { ok: false, reason: 'raw-missing', key, written, keys };
    const text = String(raw);
    if (checksumOf(text) !== plan.checksums[key]) return { ok: false, reason: 'source-changed', key, written, keys };
    try { await timed(store.set(key, text)); } catch { return { ok: false, reason: 'store-write-failed', key, written, keys }; }
    let back;
    try { back = await timed(store.get(key)); } catch { return { ok: false, reason: 'store-read-failed', key, written, keys }; }
    if (back === null || back === undefined) return { ok: false, reason: 'store-empty', key, written, keys };
    if (typeof back !== 'string') return { ok: false, reason: 'store-not-text', key, written, keys };
    if (checksumOf(back) !== plan.checksums[key]) return { ok: false, reason: 'store-mismatch', key, written, keys };
    keys.push(key);
    checksums[key] = plan.checksums[key];
    written += 1;
  }

  // Last, and only now: the door the read side opens on.
  let payload;
  try {
    payload = writeMarker(storage, { keys, checksums, at: now });
  } catch {
    return { ok: false, reason: 'marker-not-written', written, keys };
  }
  // The marker also lives in the store: when the browser's own copy is lost, the marker goes with it, and a copy nobody can verify
  // brings nothing back. Read back like the keys; a failure here leaves the import done and says the marker has no second home.
  let markerInStore = false;
  try {
    await timed(store.set(IMPORT_MARKER_KEY, payload));
    markerInStore = (await timed(store.get(IMPORT_MARKER_KEY))) === payload;
  } catch { markerInStore = false; }
  return { ok: true, reason: 'imported', written, keys, marker: IMPORT_MARKER_KEY, markerInStore };
}
