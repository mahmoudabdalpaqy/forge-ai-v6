// @ts-check
// Forge V6 core - typed state ownership.
//
// Spec P1: "typed state ownership and preventing undocumented
// wrapping/redefining of functions". V5 state is a set of shared functions on
// `Forge.state` that any script can call; nothing records which module owns
// which key. Here every state key has exactly one declared owner, and a writer
// that does not own the key fails closed with E_POLICY_DENIED instead of
// silently changing another module's data.
//
// The V5 `Forge.state` object is injected, never imported (pure module).
import { ERROR_CODES, ForgeError } from '../contracts/index.js';

/**
 * Every data key on the real V5 `Forge.state` store (core/forge-state.js plus
 * `state.ide` set by editor/editor-state.js), functions excluded.
 * tests/contracts/state-ownership.test.js asserts this list equals the live
 * runtime's keys, so a new V5 state key cannot appear unowned.
 */
export const STATE_KEYS = Object.freeze(['cfg', 'files', 'hist', 'snaps', 'mem', 'run', 'queue', 'checkpoints', 'modelStats', 'heldPatch', 'ui', 'ide']);

/**
 * @param {{ owners?: Record<string, string[]> }} [options]
 */
export function createOwnershipRegistry(options = {}) {
  /** @type {Map<string, string>} */
  const declared = new Map();
  const owners = options.owners || {};
  for (const [owner, keys] of Object.entries(owners)) {
    for (const key of keys) {
      const existing = declared.get(key);
      if (existing && existing !== owner) {
        throw new ForgeError(ERROR_CODES.CONFLICT, `state key "${key}" is declared by both "${existing}" and "${owner}"`, { details: { key, owners: [existing, owner] } });
      }
      declared.set(key, owner);
    }
  }

  const registry = {
    /** @param {string} key */
    ownerOf: (key) => declared.get(key) || null,
    /** @param {string} owner @param {string} key */
    owns: (owner, key) => declared.get(key) === owner,
    /**
     * @param {string} owner
     * @param {string} key
     */
    assertWrite(owner, key) {
      const actual = declared.get(key);
      if (actual !== owner) {
        const suffix = actual ? ` (owned by "${actual}")` : ' (unowned key: declare it before writing)';
        throw new ForgeError(ERROR_CODES.POLICY_DENIED, `"${owner}" may not write state key "${key}"${suffix}`, { details: { owner, key, actualOwner: actual || null } });
      }
      return true;
    },
    /** @param {string} owner */
    keysOf: (owner) => [...declared.entries()].filter(([, o]) => o === owner).map(([k]) => k).sort(),
    /** @param {string[]} keys */
    unowned: (keys) => keys.filter((k) => !declared.has(k)),
    snapshot: () => Object.freeze(Object.fromEntries([...declared.entries()].sort(([a], [b]) => a.localeCompare(b)))),
  };
  return Object.freeze(registry);
}

/**
 * A scoped writer over the injected V5 state namespace. Every write goes
 * through the ownership check; reads pass through unchanged.
 * @param {{ state: any, ownership: any, owner: string }} options
 */
export function createOwnedState(options) {
  const { state, ownership, owner } = options;
  if (!state || typeof state !== 'object') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'createOwnedState: a V5 state namespace must be injected', { details: { owner } });
  }
  if (!ownership || typeof ownership.assertWrite !== 'function') {
    throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, 'createOwnedState: an ownership registry must be injected', { details: { owner } });
  }
  for (const method of ['getFiles', 'replaceFiles', 'setFiles', 'setHist', 'setMem', 'setBusy', 'getSummary']) {
    if (typeof state[method] !== 'function') {
      throw new ForgeError(ERROR_CODES.CONTRACT_INVALID, `createOwnedState: V5 state is missing ${method}`, { details: { owner, method } });
    }
  }

  /**
   * @param {string} key
   * @param {() => any} fn
   */
  function write(key, fn) {
    ownership.assertWrite(owner, key);
    return fn();
  }

  return Object.freeze({
    owner,
    getFiles: () => state.getFiles(),
    getSummary: () => state.getSummary(),
    replaceFiles: (files, ...rest) => write('files', () => state.replaceFiles(files, ...rest)),
    setFiles: (files, ...rest) => write('files', () => state.setFiles(files, ...rest)),
    setHist: (hist, ...rest) => write('hist', () => state.setHist(hist, ...rest)),
    setMem: (mem, ...rest) => write('mem', () => state.setMem(mem, ...rest)),
    setBusy: (busy, ...rest) => write('busy', () => state.setBusy(busy, ...rest)),
  });
}
