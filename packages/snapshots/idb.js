// P7 post-10, idea 3, slice 2: the real storage the per-step snapshots live in.
//
// The store (store.js) talks to a tiny interface: get(store, key), put(store, value), del(store, key), all(store). This module
// gives it IndexedDB, and nothing else: it decides nothing about what a snapshot is. Its whole job is to make a browser write
// look like the interface the store was proven against, including the part that matters most - a write the browser refuses
// (QuotaExceededError) rejects the promise instead of throwing somewhere the store cannot see, so the store can record the
// capture as incomplete rather than lose it.
//
// What this proves: every request the store makes becomes one IndexedDB transaction, a refused write rejects, and a missing or
// broken IndexedDB yields null instead of an exception during startup.
// What this does NOT prove: how a browser behaves under real quota pressure - that is the page run's job (tests/browser).

/** The four stores the snapshot store needs, all keyed by `id`. */
export const STORE_NAMES = Object.freeze(['blobs', 'snapshots', 'journal', 'meta']);
export const DB_NAME = 'forge-snapshots';
export const DB_VERSION = 1;

/**
 * Open the database and return the store interface, or null when this browser has no usable IndexedDB. Never throws: a page
 * that cannot store snapshots must still start, and say so, rather than fail to load.
 * @param {{indexedDB?: any, name?: string, version?: number}} [input]
 * @returns {Promise<{get: Function, put: Function, del: Function, all: Function, close: Function}|null>}
 */
export function openSnapshotDb(input) {
  const i = /** @type {any} */ (input || {});
  // No guard on the factory itself: a missing or malformed one throws inside the promise below and is caught there, so every
  // way of having no usable IndexedDB ends in the same place - null - instead of two paths that must agree.
  const factory = i.indexedDB || (typeof globalThis !== 'undefined' ? /** @type {any} */ (globalThis).indexedDB : null);
  const name = typeof i.name === 'string' && i.name ? i.name : DB_NAME;
  const version = Number.isInteger(i.version) ? i.version : DB_VERSION;
  return new Promise((resolve) => {
    let req;
    try { req = factory.open(name, version); } catch { resolve(null); return; }
    if (!req || typeof req !== 'object') { resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORE_NAMES) {
        if (!db.objectStoreNames || typeof db.objectStoreNames.contains !== 'function' || !db.objectStoreNames.contains(s)) {
          db.createObjectStore(s, { keyPath: 'id' });
        }
      }
    };
    // A refused open (private mode, a blocked upgrade) is not an exception: the caller gets null and the panel says so.
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
    req.onsuccess = () => resolve(adapter(req.result));
  });
}

/** The store interface, over one open database. */
function adapter(db) {
  /**
   * One transaction, one request, and a promise that settles on the TRANSACTION's outcome - not the request's. A request can
   * succeed and its transaction still abort (a quota failure arrives exactly that way, and so does a commit failure), so
   * resolving on `req.onsuccess` would report a write the browser gave up on and the store would record a complete capture it
   * does not have. The request's result is kept and handed over when the transaction commits.
   */
  const run = (storeName, mode, request) => new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeName, mode);
    } catch (e) {
      reject(e);
      return;
    }
    let result;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      reject(e);
    };
    // A quota failure arrives as a transaction abort, not only as a request error: both must reject, or the store would wait
    // forever on a write the browser already gave up on.
    tx.onabort = () => fail(tx.error || new Error('indexeddb: the transaction was aborted'));
    tx.onerror = () => fail(tx.error || new Error('indexeddb: the transaction failed'));
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = request(tx.objectStore(storeName));
    } catch (e) {
      fail(e);
      return;
    }
    if (!req) return; // nothing to read: the transaction's completion is the answer
    req.onsuccess = () => { result = req.result; };
    req.onerror = () => fail(req.error || new Error('indexeddb: the request failed'));
  });

  return Object.freeze({
    /** One record, or null: the store distinguishes "not there" from "there" and never from undefined. */
    async get(store, key) {
      const value = await run(store, 'readonly', (s) => s.get(key));
      return value === undefined ? null : value;
    },
    async put(store, value) {
      await run(store, 'readwrite', (s) => s.put(value));
      return value && value.id;
    },
    async del(store, key) {
      await run(store, 'readwrite', (s) => s.delete(key));
    },
    async all(store) {
      const value = await run(store, 'readonly', (s) => s.getAll());
      return Array.isArray(value) ? value : [];
    },
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  });
}
