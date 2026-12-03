// The run: what happens when a person presses the check. It is staged.
//
// 1. Every carried value is written under a staging prefix in the store and read back against its checksum. Nothing the store
//    already holds under a real name is touched while this happens.
// 2. Only when every staged value verified, the real keys and the marker are written in ONE store transaction: all of them land or
//    none do. That transaction is the commit point and nothing else is.
// 3. The staging copies are removed. A run that fails before step 2 therefore leaves the store exactly as it was, so a saved copy
//    that verified before still verifies after.
//
// Nothing here deletes anything the project holds. The browser's own marker is written after the commit.
import { checksumOf } from './import-v5.js';
import { writeMarker, markerPayload, IMPORT_MARKER_KEY } from './read-source.js';

export const STAGE_PREFIX = 'forge.import.stage.';

const timed = (promise) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = globalThis.setTimeout(() => reject(new Error('timeout')), 1000); });
  return Promise.race([promise, limit]).finally(() => globalThis.clearTimeout(timer));
};

const clearStage = async (store, names) => {
  for (const name of names) { try { await timed(store.remove(name)); } catch { /* best effort: staging names are never read as a project */ } }
};

/** Remove every staging key. They are never read as a project, so this cannot cost anything; it runs when the page opens. */
export async function sweepStage(store) {
  if (!store || store.available !== true) return { swept: 0, reason: 'store-unavailable' };
  let names = [];
  // A listing that failed is said, not read as "nothing to sweep": staged keys stay behind (harmless, never read as a project) and the caller can tell.
  try { names = (await timed(store.keys())).filter((k) => typeof k === 'string' && k.startsWith(STAGE_PREFIX)); } catch { return { swept: 0, reason: 'listing-failed' }; }
  await clearStage(store, names);
  return { swept: names.length, reason: null };
}

/**
 * @param {{ storage: any, store: any, plan: any, now?: number }} options
 * @returns {Promise<{ ok: boolean, reason: string, key?: string, written: number, keys: string[], marker?: string, markerInStore?: boolean }>}
 *   `written` counts keys made live in the store. It is 0 for every failure before the commit, because nothing was made live.
 */
export async function runImport(options) {
  const { storage, store, plan } = options;
  const now = typeof options.now === 'number' ? options.now : Date.now();
  if (!storage || typeof storage.getItem !== 'function') return { ok: false, reason: 'no-raw', written: 0, keys: [] };
  if (!store || store.available !== true) return { ok: false, reason: 'store-unavailable', written: 0, keys: [] };
  if (typeof store.setMany !== 'function') return { ok: false, reason: 'store-no-batch', written: 0, keys: [] };
  if (!plan || !Array.isArray(plan.carried) || plan.carried.length === 0) return { ok: false, reason: 'empty-plan', written: 0, keys: [] };
  // A marker over the carried keys only, with refused keys left out, would verify while the project it describes is missing them.
  if (Array.isArray(plan.refused) && plan.refused.length > 0) return { ok: false, reason: 'refused-keys', written: 0, keys: [] };

  // Read and check every source value before the store is asked for anything.
  const values = {};
  const keys = [];
  const checksums = {};
  for (const item of plan.carried) {
    const key = item.key;
    let raw;
    try { raw = storage.getItem(key); } catch { return { ok: false, reason: 'raw-unreadable', key, written: 0, keys: [] }; }
    if (raw === null || raw === undefined) return { ok: false, reason: 'raw-missing', key, written: 0, keys: [] };
    const text = String(raw);
    if (checksumOf(text) !== plan.checksums[key]) return { ok: false, reason: 'source-changed', key, written: 0, keys: [] };
    values[key] = text;
    keys.push(key);
    checksums[key] = plan.checksums[key];
  }

  // Step 1: stage and verify.
  const staged = [];
  const fail = async (reason, key) => { await clearStage(store, staged); return { ok: false, reason, key, written: 0, keys: [] }; };
  for (const key of keys) {
    const name = STAGE_PREFIX + key;
    staged.push(name);
    try { await timed(store.set(name, values[key])); } catch { return fail('store-write-failed', key); }
    let back;
    try { back = await timed(store.get(name)); } catch { return fail('store-read-failed', key); }
    if (back === null || back === undefined) return fail('store-empty', key);
    if (typeof back !== 'string') return fail('store-not-text', key);
    if (checksumOf(back) !== checksums[key]) return fail('store-mismatch', key);
  }

  // Step 2: the commit. The real keys and the marker's second home land together or not at all.
  const payload = markerPayload({ keys, checksums, at: now });
  try { await timed(store.setMany({ ...values, [IMPORT_MARKER_KEY]: payload })); } catch { return fail('commit-failed'); }
  await clearStage(store, staged);

  // Step 3: the browser's own marker. The store already holds the copy and its marker; this is the copy the page reads at open.
  try {
    writeMarker(storage, { keys, checksums, at: now });
  } catch {
    return { ok: false, reason: 'marker-not-written', written: keys.length, keys };
  }
  return { ok: true, reason: 'imported', written: keys.length, keys, marker: IMPORT_MARKER_KEY, markerInStore: true };
}
