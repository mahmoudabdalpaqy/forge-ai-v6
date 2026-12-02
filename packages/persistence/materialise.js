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
import { verifyStore, readMarker, writeMarker, parseMarker, projectIsGone, IMPORT_MARKER_KEY } from './read-source.js';
import { applyImport } from './import-apply.js';
import { checksumOf } from './import-v5.js';

/**
 * @param {{ storage: any, store: any, marker: any, now?: number, appCopy?: () => Promise<any> }} options
 * @returns {Promise<{ materialised: boolean, reason: string, keys: string[], at: number | null }>}
 */
export async function materialise(options) {
  const { storage, store } = options;
  let marker = options.marker;
  if (!storage || typeof storage.setItem !== 'function') return { materialised: false, reason: 'no-raw', keys: [], at: null };
  if (!store || store.available !== true) return { materialised: false, reason: 'store-unavailable', keys: [], at: null };
  if (!marker) return { materialised: false, reason: 'no-marker', keys: [], at: null };

  // When the project is gone, the store's own marker decides. It was committed in one step with the data it describes, while the
  // browser's marker is written afterwards, so a crash between the two leaves the browser's one stale and the store's the only good one.
  if (projectIsGone(storage, marker)) {
    let text = null;
    try { text = await store.get(IMPORT_MARKER_KEY); } catch { text = null; }
    const own = parseMarker(text);
    if (own) marker = own;
  }

  // The app keeps a copy of its own too, written on every save, so in ordinary use it can be newer than the saved copy. The later of
  // the two wins. On a tie, or when either time cannot be read, the app's copy wins when it holds a project: it is what the app would
  // have opened from anyway, so nothing changes for the person. The saved copy is used only when it is provably newer.
  if (typeof options.appCopy === 'function' && projectIsGone(storage, marker)) {
    let app = null;
    try { app = await options.appCopy(); } catch { app = null; }
    if (app && app.hasFiles === true) {
      const readable = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : NaN);
      const appAt = readable(app.at);
      const savedAt = readable(marker.at);
      const savedIsNewer = Number.isFinite(appAt) && Number.isFinite(savedAt) && savedAt > appAt;
      if (!savedIsNewer) return { materialised: false, reason: 'app-copy', keys: [], at: Number.isFinite(appAt) ? appAt : null };
    }
  }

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
  const held = readMarker(storage);
  if (!held || JSON.stringify(held.checksums) !== JSON.stringify(marker.checksums)) {
    try { writeMarker(storage, { keys: marker.keys, checksums: marker.checksums, at: typeof marker.at === 'number' ? marker.at : undefined }); } catch { /* the project is back; the marker comes from the store next open */ }
  }
  return { materialised: true, reason: 'restored', keys: carried.map((c) => c.key), at: typeof marker.at === 'number' ? marker.at : null };
}
