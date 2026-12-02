// @ts-check
// P8 slice 3: the V5 import's PLAN - what would be carried, what is refused, what is never migrated, and what is not there.
//
// This half is pure on purpose. It reads an injected storage (`getItem`) and returns a report; it writes nothing, so it can be
// compared field by field against what a run does later (the design's "the scratch preview's report and the run's report agree"),
// and it can be tested without a database. The apply half lands with the per-file table.
//
// The key list comes from the same tables the write gate uses, so a key cannot be carried here and unowned there.
import { STATE_KEY_STORAGE, NOT_STATE, PREFIX_STATE, describeStorageKey } from './ownership.js';

/** Keys the document marks `never migrate`: secrets. They are never read, so they are never carried, and the plan says so. */
export const NEVER_MIGRATE = Object.freeze(['forge.helper.token', 'forge.model.onlineKey']);

/** The storage keys this plan carries: every mapped key, the families' base, and the not-state rows that hold data. */
export const CARRIED_KEYS = Object.freeze([
  ...Object.values(STATE_KEY_STORAGE).flat(),
  ...Object.keys(NOT_STATE),
]);

/** The dual-written keys (ADR-P8-03): carried, and still written to V5 for a window because the facade cannot reach them. */
export const DUAL_WRITTEN = Object.freeze(['forge.mem', 'forge.brains.registry.checksums', 'forge.v6.planning']);

/** A bound on one value, so a runaway entry is refused with a reason instead of being half-carried. */
export const MAX_VALUE_BYTES = 8 * 1024 * 1024;

/** FNV-1a over the UTF-8 bytes, as 16 hex characters. A checksum of what was read, not a security hash: it is compared against a
 *  re-read of the same bytes, and the pin gate owns integrity for the engine asset. */
export function checksumOf(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i) & 0xff;
    h1 ^= c; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + c) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Plan the import.
 * @param {{ storage: { getItem: (key: string) => string | null }, now?: number }} options
 * @returns {{ carried: any[], refused: any[], notMigrated: string[], neverMigrate: string[], perFile: any[], dualWritten: string[], checksums: Record<string, string>, totals: Record<string, number> }}
 */
export function planImport(options) {
  const { storage } = options;
  if (!storage || typeof storage.getItem !== 'function') throw new Error('import: a storage with getItem is required');
  const now = typeof options.now === 'number' ? options.now : Date.now();

  const carried = [];
  const refused = [];
  const notMigrated = [];
  const perFile = [];
  const checksums = {};

  for (const key of CARRIED_KEYS) {
    let raw;
    try { raw = storage.getItem(key); } catch (err) {
      refused.push({ key, reason: 'read-failed', detail: String((err && err.message) || err) });
      continue;
    }
    if (raw === null || raw === undefined) { notMigrated.push(key); continue; }
    const text = String(raw);
    if (text.length > MAX_VALUE_BYTES) { refused.push({ key, reason: 'too-large', bytes: text.length, limit: MAX_VALUE_BYTES }); continue; }
    let value;
    try { value = JSON.parse(text); } catch { refused.push({ key, reason: 'not-json', bytes: text.length }); continue; }
    checksums[key] = checksumOf(text);
    const described = describeStorageKey(key);
    carried.push({ key, stateKey: described.kind === 'state' ? described.stateKey : null, bytes: text.length, at: now, value });
    if (key === 'forge.files') {
      // Per-file rows: the design carries forge.files as one record per file plus a manifest, not as one blob.
      const files = value && typeof value === 'object' ? value : {};
      for (const [path, content] of Object.entries(files)) {
        const body = typeof content === 'string' ? content : JSON.stringify(content);
        perFile.push({ path, bytes: body.length, checksum: checksumOf(body) });
      }
    }
  }

  // The families: a prefix key cannot be read by name, so the plan reports the prefix as not enumerated rather than pretending it
  // was carried. The enumeration belongs to the registry the prefix points at.
  for (const prefix of Object.keys(PREFIX_STATE)) {
    if (!notMigrated.includes(prefix)) notMigrated.push(prefix);
  }

  return {
    carried,
    refused,
    notMigrated: notMigrated.sort(),
    neverMigrate: [...NEVER_MIGRATE],
    perFile: perFile.sort((a, b) => a.path.localeCompare(b.path)),
    dualWritten: [...DUAL_WRITTEN],
    checksums,
    totals: {
      carried: carried.length,
      refused: refused.length,
      notMigrated: notMigrated.length,
      neverMigrate: NEVER_MIGRATE.length,
      perFile: perFile.length,
    },
  };
}
