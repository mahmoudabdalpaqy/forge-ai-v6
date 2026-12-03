// @ts-check
// The destination the import has been missing. Everything the carried project keys live in today is localStorage, so a plan that
// says "5 items will move" had nowhere to move them to. This is that place: one key-value store per origin, holding the raw string
// for each key exactly as localStorage holds it, plus the checksum that was read, so a later reader can tell whether what it gets
// back is what was imported.
//
// Two rules, both of them about what happens when the store is not there:
//
//   - It never throws at open. A private window, an exhausted quota and a browser with no IndexedDB all produce the same thing: a
//     store whose `available` is false and whose reason says why. A caller then falls back to the raw side, which is what the app
//     reads today, so the project renders either way.
//   - It never half-reports. `set` resolves only after the transaction completes, and rejects with a KeyStoreError when it does
//     not, so a write that did not land cannot be mistaken for one that did.
//
// What is NOT here: nothing deletes from localStorage, and nothing reads the store yet. The read flip and the run are their own
// commits, and this module is only the place they will both talk to.

const DB_NAME = 'forge.kv';
const OPEN_TIMEOUT_MS = 2000;
const GET_TIMEOUT_MS = 1000;

/** Race a promise against a timer. A stalled IndexedDB is a normal browser failure, so it resolves to the fallback, never hangs. */
function within(promise, ms, fallback) {
  let timer;
  const timeout = new Promise((resolve) => { timer = globalThis.setTimeout(() => resolve(fallback), ms); });
  return Promise.race([promise.catch(() => fallback), timeout]).finally(() => globalThis.clearTimeout(timer));
}
const DB_VERSION = 1;
const STORE = 'kv';

export class KeyStoreError extends Error {
  /** @param {string} reason @param {string} key */
  constructor(reason, key) {
    super(`key-store: ${reason} for "${key}"`);
    this.name = 'KeyStoreError';
    this.reason = reason;
    this.key = key;
  }
}

/** A store that is not there. Every method says so; none of them pretends to have written. */
const TIMED_OUT = Symbol('timed-out');

function unavailable(reason) {
  const refuse = (key) => { throw new KeyStoreError(reason, key); };
  return {
    available: false,
    reason,
    get: async (key) => refuse(key),
    set: async (key) => refuse(key),
    remove: async (key) => refuse(key),
    setMany: async () => refuse('setMany'),
    apply: async () => refuse('apply'),
    keys: async (key) => refuse(key || 'keys'),
    close: () => {},
  };
}

/**
 * An in-memory store with the same shape, for tests and for a browser with no IndexedDB. It is a real store, not a stub: the run
 * writes into it exactly as it writes into the database, and its values do not survive a reload, which is the one difference a
 * caller has to know about.
 * @param {Record<string, string>} [initial]
 */
let memoryCount = 0;
export function memoryKeyStore(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  let failApply = 0;
  let failKeys = 0;
  return {
    name: `memory:${++memoryCount}`,
    available: true,
    reason: 'memory',
    durable: false,
    get: async (key) => (map.has(key) ? map.get(key) : null),
    set: async (key, value) => { map.set(String(key), String(value)); },
    remove: async (key) => { map.delete(String(key)); },
    setMany: async (entries) => { for (const [k, v] of Object.entries(entries)) map.set(k, String(v)); },
    /** Sets and removes in ONE step: all land or none do. `failApply(n)` makes the next n calls fail with nothing written (a refused or killed transaction). */
    apply: async (/** @type {{set?: Record<string,string>, remove?: string[]}} */ change = {}) => {
      const { set, remove } = change;
      if (failApply > 0) { failApply -= 1; throw new KeyStoreError('write-failed', 'apply'); }
      for (const [k, v] of Object.entries(set || {})) map.set(String(k), String(v));
      for (const k of remove || []) map.delete(String(k));
    },
    /** Arm `n` failures. They are consumed by apply calls and cleared by `disarm()`; a test that arms and never consumes calls `disarm()` at its end. */
    failApply: (n = 1) => { failApply = n; },
    disarm: () => { failApply = 0; },
    /** How many armed failures are still waiting (0 when none): lets a test prove nothing leaks into a later call. */
    armed: () => failApply,
    /** Make the next `n` listings fail like a read that could not start. */
    failKeys: (n = 1) => { failKeys = n; },
    keys: async () => { if (failKeys > 0) { failKeys -= 1; throw new KeyStoreError('read-failed', 'keys'); } return Array.from(map.keys()); },
    close: () => {},
  };
}

/** Turn an IDBRequest into a promise without depending on a DOM lib being present. */
function done(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('request failed'));
  });
}

function finished(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error || new Error('transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

/**
 * Open the store. Resolves to a working store or to an unavailable one; it does not reject, so a boot path can call it without a
 * try around it and still be sure it gets something it can ask.
 * @param {{ indexedDB?: any, name?: string, openTimeoutMs?: number }} [options]
 */
export async function openKeyStore(options = {}) {
  const idb = options.indexedDB || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).indexedDB : null);
  const name = options.name || DB_NAME;
  if (!idb || typeof idb.open !== 'function') return unavailable('no-indexeddb');
  let db;
  try {
    const request = idb.open(name, DB_VERSION);
    // The store is created here, on the one open that is allowed to change the schema; every later open finds it already there.
    request.onupgradeneeded = () => {
      const opening = request.result;
      if (opening && opening.objectStoreNames && !opening.objectStoreNames.contains(STORE)) opening.createObjectStore(STORE);
    };
    let failed = false;
    const opening = done(request).catch(() => { failed = true; return null; });
    db = await within(opening, typeof options.openTimeoutMs === 'number' && options.openTimeoutMs > 0 ? options.openTimeoutMs : OPEN_TIMEOUT_MS, null);
    if (!db) return unavailable(failed ? 'open-failed' : 'open-timeout');
  } catch {
    return unavailable('open-failed');
  }
  if (!db || !db.objectStoreNames || !db.objectStoreNames.contains(STORE)) {
    // A first open needs the store created. Creating it needs a version change, which is a different call, so this reports the
    // gap rather than opening something that cannot hold a key.
    try { db && db.close && db.close(); } catch { /* nothing to close */ }
    return unavailable('no-store');
  }

  const store = {
    name: `indexeddb:${name}`,
    available: true,
    reason: 'indexeddb',
    durable: true,
    /** @param {string} key */
    get: async (key) => {
      let tx;
      try { tx = db.transaction(STORE, 'readonly'); } catch { throw new KeyStoreError('tx-failed', key); }
      const req = tx.objectStore(STORE).get(String(key));
      const value = await within(done(req), GET_TIMEOUT_MS, TIMED_OUT);
      if (value === TIMED_OUT) throw new KeyStoreError('read-timeout', key);
      return value === undefined ? null : value;
    },
    /** @param {string} key @param {string} value */
    set: async (key, value) => {
      let tx;
      try { tx = db.transaction(STORE, 'readwrite'); } catch { throw new KeyStoreError('tx-failed', key); }
      const settled = finished(tx);
      tx.objectStore(STORE).put(String(value), String(key));
      // The transaction is what decides: a put that throws inside a transaction that then aborts must not resolve here.
      await settled.catch(() => { throw new KeyStoreError('write-failed', key); });
    },
    /**
     * Several keys in ONE transaction: all of them land or none do. This is what lets a run stage its copy first and make it live in
     * a single step.
     * @param {Record<string, string>} entries
     */
    setMany: async (entries) => {
      let tx;
      try { tx = db.transaction(STORE, 'readwrite'); } catch { throw new KeyStoreError('tx-failed', 'setMany'); }
      const settled = finished(tx);
      const objects = tx.objectStore(STORE);
      try { for (const [k, v] of Object.entries(entries)) objects.put(String(v), String(k)); } catch { try { tx.abort(); } catch { /* already over */ } }
      await settled.catch(() => { throw new KeyStoreError('write-failed', 'setMany'); });
    },
    /**
     * Sets and removes in ONE transaction: all land or none do. Resolves only when the transaction completes.
     * @param {{set?: Record<string,string>, remove?: string[]}} change
     */
    apply: async (change) => {
      const { set, remove } = change || {};
      let tx;
      try { tx = db.transaction(STORE, 'readwrite'); } catch { throw new KeyStoreError('tx-failed', 'apply'); }
      const settled = finished(tx);
      const objects = tx.objectStore(STORE);
      try {
        for (const [k, v] of Object.entries(set || {})) objects.put(String(v), String(k));
        for (const k of remove || []) objects.delete(String(k));
      } catch { try { tx.abort(); } catch { /* already over */ } }
      await settled.catch(() => { throw new KeyStoreError('write-failed', 'apply'); });
    },
    /** @param {string} key */
    remove: async (key) => {
      let tx;
      try { tx = db.transaction(STORE, 'readwrite'); } catch { throw new KeyStoreError('tx-failed', key); }
      const settled = finished(tx);
      tx.objectStore(STORE).delete(String(key));
      await settled.catch(() => { throw new KeyStoreError('remove-failed', key); });
    },
    keys: async () => {
      let tx;
      // A listing that could not be read is an error, never an empty list: a caller that builds a backup or a copy from it would
      // otherwise record "nothing there" for a store it simply failed to read.
      try { tx = db.transaction(STORE, 'readonly'); } catch { throw new KeyStoreError('read-failed', 'keys'); }
      const result = await done(tx.objectStore(STORE).getAllKeys()).catch(() => { throw new KeyStoreError('read-failed', 'keys'); });
      return Array.isArray(result) ? result.map(String) : [];
    },
    close: () => { try { db.close(); } catch { /* already closed */ } },
  };
  return store;
}

export const KEY_STORE_NAMES = Object.freeze({ DB_NAME, STORE, DB_VERSION });
