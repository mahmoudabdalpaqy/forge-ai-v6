// @ts-check
// Bringing the project back from the durable copy. This is the step that makes the store worth having: when the app opens and the
// marker verifies three-way, the store's values are written into the copy every reader already uses, through the same staging and
// commit machinery an import uses, so a crash leaves either the old project or the new one and never half of each.
//
// Two rules:
//   - Nothing is materialised unless verifyStore passes. A store that is behind, corrupted or unreadable leaves the page exactly as
//     it is, which is the copy the person already has.
//   - A materialise that writes is never silent. The result says what was restored and the time the copy was taken, so the caller can
//     tell the person; a project that comes back without a word is how a person stops trusting every save.
import { verifyStore, readMarker, writeMarker } from './read-source.js';
import { applyImport } from './import-apply.js';
import { checksumOf } from './import-v5.js';

/**
 * @param {{ storage: any, store: any, marker: any, now?: number }} options
 * @returns {Promise<{ materialised: boolean, reason: string, keys: string[], at: number | null }>}
 */
export async function materialise(options) {
  const { storage, store, marker } = options;
  if (!storage || typeof storage.setItem !== 'function') return { materialised: false, reason: 'no-raw', keys: [], at: null };
  if (!store || store.available !== true) return { materialised: false, reason: 'store-unavailable', keys: [], at: null };
  if (!marker) return { materialised: false, reason: 'no-marker', keys: [], at: null };

  const verification = await verifyStore({ storage, store, marker });
  if (!verification.ok) return { materialised: false, reason: verification.reason || 'not-verified', keys: [], at: null };
  // Only a project that is gone is brought back. A project that is there and matches is the normal open: writing it again would put
  // up "restored" on every visit, and a line that is always on tells a person nothing.
  if (verification.reason !== 'restore') return { materialised: false, reason: 'in-sync', keys: [], at: null };

  // What is written is what the store holds, key by key, with the checksums the marker recorded: the store and the marker agreed a
  // moment ago, and applyImport re-checks every value against its own record before it stages anything.
  const carried = [];
  const checksums = {};
  for (const key of marker.keys) {
    let value;
    try { value = await store.get(key); } catch { return { materialised: false, reason: 'store-read-failed', keys: [], at: null }; }
    if (typeof value !== 'string') return { materialised: false, reason: 'store-not-text', keys: [], at: null };
    if (checksumOf(value) !== marker.checksums[key]) return { materialised: false, reason: 'store-mismatch', keys: [], at: null };
    let parsed;
    try { parsed = JSON.parse(value); } catch { parsed = value; }
    carried.push({ key, value: parsed });
    checksums[key] = marker.checksums[key];
  }

  const result = applyImport({ plan: { carried, checksums, refused: [] }, target: storage, now: options.now });
  if (!result || result.applied !== true) {
    return { materialised: false, reason: (result && result.reason) || 'apply-failed', keys: [], at: null };
  }
  // A wipe took the marker with it: it came back from the store, so it goes back beside the project it describes.
  if (!readMarker(storage)) {
    try { writeMarker(storage, { keys: marker.keys, checksums: marker.checksums, at: typeof marker.at === 'number' ? marker.at : undefined }); } catch { /* the project is back; the marker comes from the store next open */ }
  }
  return { materialised: true, reason: 'restored', keys: carried.map((c) => c.key), at: typeof marker.at === 'number' ? marker.at : null };
}
