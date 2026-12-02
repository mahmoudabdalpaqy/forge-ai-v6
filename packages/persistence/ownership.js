// @ts-check
// P8 slice 3: which storage key belongs to which V5 state key, and the per-key write gate (ADR-P8-03, docs/P8_DESIGN.md §4.3).
//
// Two questions this file answers with data rather than with a convention:
//   - a storage key written by the import: which state key does it carry, and who owns that key?
//   - a write to a storage key from a module: is that module allowed to write it?
//
// The table is checked against docs/P8_V5_KEYS.md by a test, so a carried key that is in the document and missing here fails
// rather than being silently unmigrated, and a key that is neither owned nor declared `not-state` is refused instead of
// defaulting open.
import { STATE_KEYS, V5_STATE_OWNERS, V5_STATE_WRITERS, createOwnershipRegistry } from '../core/state-ownership.js';

/**
 * state key -> the storage keys that carry it. An empty list is an honest answer, not a gap: those keys live only in memory, and
 * a test asserts every declared state key appears here either with keys or with none.
 */
export const STATE_KEY_STORAGE = Object.freeze({
  cfg: Object.freeze(['forge.cfg']),
  files: Object.freeze(['forge.files']),
  hist: Object.freeze(['forge.hist']),
  snaps: Object.freeze(['forge.snaps']),
  mem: Object.freeze(['forge.mem']),
  run: Object.freeze(['forge.run']),
  queue: Object.freeze(['forge.queue']),
  checkpoints: Object.freeze(['forge.cps']),
  modelStats: Object.freeze(['forge.mstats']),
  heldPatch: Object.freeze([]),
  ui: Object.freeze([]),
  ide: Object.freeze(['forge.ide.prefs']),
});

/** Storage keys that carry data but are not a V5 state key, each with the reason it is not one. */
export const NOT_STATE = Object.freeze({
  'forge.brains.registry': 'the brain registry is its own repository, read and written by the brain registry module',
  'forge.brains.registry.checksums': 'the checksum sidecar of that registry; carried and dual-written, owned with it',
  'forge.brain.metadata': 'brain metadata is registry data, not V5 state',
  'forge.brain.factory.templates': 'factory templates are data the factory owns, not V5 state',
  'forge.brain.factory.versions': 'factory versions are data the factory owns, not V5 state',
  'forge.skills.registry': 'the skill registry is its own repository',
  'forge.v6.planning': 'the planning store is a V6 module store, dual-written; it is not a V5 state key',
});

/** Families: a storage key that starts with the prefix carries the state key. */
export const PREFIX_STATE = Object.freeze({ 'forge.brain.mem.': 'mem' });

/** @type {Record<string, string>} storage key -> state key, derived so the two can never disagree. */
const STORAGE_TO_STATE = Object.freeze(Object.entries(STATE_KEY_STORAGE).reduce((acc, [stateKey, keys]) => {
  for (const key of keys) {
    if (acc[key]) throw new Error(`ownership: storage key "${key}" is mapped to both "${acc[key]}" and "${stateKey}"`);
    acc[key] = stateKey;
  }
  return acc;
}, /** @type {Record<string, string>} */ ({})));

export const STORAGE_KEY_TO_STATE = STORAGE_TO_STATE;

/**
 * What a storage key carries.
 * @param {string} storageKey
 * @returns {{ kind: 'state', stateKey: string, owner: string, writers: string[] } | { kind: 'not-state', reason: string } | { kind: 'unowned' }}
 */
export function describeStorageKey(storageKey) {
  const exact = STORAGE_TO_STATE[storageKey];
  const stateKey = exact || Object.entries(PREFIX_STATE).find(([prefix]) => storageKey.startsWith(prefix))?.[1];
  if (stateKey) {
    const registry = createOwnershipRegistry({ owners: V5_STATE_OWNERS, writers: V5_STATE_WRITERS });
    const owner = registry.ownerOf(stateKey);
    if (!owner) return { kind: 'unowned' };
    return { kind: 'state', stateKey, owner, writers: registry.writersOf(stateKey) };
  }
  if (Object.prototype.hasOwnProperty.call(NOT_STATE, storageKey)) return { kind: 'not-state', reason: NOT_STATE[storageKey] };
  return { kind: 'unowned' };
}

/**
 * The per-key write gate (ADR-P8-03). A key with a state owner is checked against that owner and its declared writers; a key
 * declared `not-state` is allowed to the modules the caller names for it; a key with neither is refused, never defaulted open.
 * @param {{ storageKey: string, writer: string, notStateWriters?: string[] }} options
 * @returns {{ stateKey: string | null, owner: string | null }}
 */
export function assertStorageWrite(options) {
  const { storageKey, writer, notStateWriters = [] } = options;
  if (!storageKey || typeof storageKey !== 'string') throw new Error('ownership: a storage key is required');
  if (!writer || typeof writer !== 'string') throw new Error('ownership: a writer is required');
  const described = describeStorageKey(storageKey);
  if (described.kind === 'unowned') {
    const err = new Error(`"${writer}" may not write storage key "${storageKey}" (unowned key: declare a state owner or a not-state row before writing)`);
    // @ts-expect-error - a named code on a plain Error, so callers can branch without importing the contracts package
    err.code = 'E_UNOWNED_KEY';
    // @ts-expect-error - same
    err.storageKey = storageKey;
    throw err;
  }
  if (described.kind === 'not-state') {
    if (!notStateWriters.includes(writer)) {
      const err = new Error(`"${writer}" may not write storage key "${storageKey}" (not-state: ${described.reason})`);
      // @ts-expect-error - same
      err.code = 'E_POLICY_DENIED';
      // @ts-expect-error - same
      err.storageKey = storageKey;
      throw err;
    }
    return { stateKey: null, owner: null };
  }
  const registry = createOwnershipRegistry({ owners: V5_STATE_OWNERS, writers: V5_STATE_WRITERS });
  try {
    registry.assertWrite(writer, described.stateKey);
  } catch {
    const err = new Error(`"${writer}" may not write storage key "${storageKey}" (state key "${described.stateKey}" is owned by "${described.owner}")`);
    // @ts-expect-error - same
    err.code = 'E_POLICY_DENIED';
    // @ts-expect-error - same
    err.storageKey = storageKey;
    throw err;
  }
  return { stateKey: described.stateKey, owner: described.owner };
}

export { STATE_KEYS, V5_STATE_OWNERS, V5_STATE_WRITERS };
