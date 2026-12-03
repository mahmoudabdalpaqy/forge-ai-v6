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
 * The seal: one reserved record in `meta`. While it is there every WRITE through this adapter is refused with `code: 'sealed'`,
 * checked inside the write's own transaction, so a write and the seal are ordered by the browser: a write either commits before
 * the seal does or is rolled back. Reads are never refused. With no seal the cost is that every write transaction also spans `meta`
 * (it reads the seal first), so writes to different stores no longer overlap: measured about +0.06 ms per write, not one cheap read.
 */
export const SEAL_ID = '__fold_seal__';
const sealedError = () => Object.assign(new Error('the snapshot store is sealed: it moved into the new database'), { code: 'sealed' });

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
    // The one refusal with its own meaning: the database is at a NEWER version than this code (a fold moved it and it is kept). The caller
    // gets a store whose every call fails with code 'kept', so the page can say what is true instead of "not available in this browser".
    req.onerror = () => resolve(req.error && req.error.name === 'VersionError' ? keptStore() : null);
    req.onblocked = () => resolve(null);
    req.onsuccess = () => resolve(adapter(req.result, { factory, name, version }));
  });
}

const keptError = () => Object.assign(new Error('the snapshot database was moved to a newer version and is kept; this version cannot read it'), { code: 'kept' });
function keptStore() {
  const refuse = async () => { throw keptError(); };
  return { get: refuse, put: refuse, del: refuse, all: refuse, sealed: refuse, seal: refuse, unseal: refuse, close() {} };
}

/** The store interface, over one open database. */
function adapter(first, where) {
  let db = first;
  let yielded = false; // the connection was closed because another tab asked for a version change
  let byCaller = false; // the page closed this adapter itself
  let reopening = null;
  // A fold that wants to move the database asks every open connection to let go. This one does, at once: a connection that holds on
  // blocks the version change, a blocked change stays queued in the browser, and the next tab to open the database then waits behind it.
  const watch = (d) => { try { d.onversionchange = () => { yielded = true; try { d.close(); } catch { /* already closed */ } }; } catch { /* a fake database without the property */ } };
  watch(db);
  const moved = () => Object.assign(new Error('the snapshot store was moved or changed in another window'), { code: 'moved' });
  // After yielding, the next call tries to come back, but only to a database that is still there at the version this adapter opened
  // (a refused fold leaves it so). A database that was emptied, moved on a version or deleted is NOT reopened here: reopening a deleted
  // one would create a new empty database and write into it. That call says `moved`, a typed error the page shows in words.
  const ready = async () => {
    if (byCaller) throw Object.assign(new Error('the adapter was closed'), { code: 'closed' });
    if (!yielded) return;
    if (!reopening) {
      reopening = (async () => {
        const f = where && where.factory;
        if (!f || typeof f.databases !== 'function') throw moved();
        const listed = (await f.databases()).find((d) => d.name === where.name);
        if (!listed || listed.version !== where.version) throw moved();
        const fresh = await new Promise((resolve) => { const r = f.open(where.name, where.version); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(null); r.onblocked = () => resolve(null); });
        if (!fresh) throw moved();
        if (fresh.objectStoreNames && STORE_NAMES.some((s) => !fresh.objectStoreNames.contains(s))) { try { fresh.close(); } catch { /* done */ } throw moved(); }
        db = fresh; yielded = false; watch(db);
      })().finally(() => { reopening = null; });
    }
    await reopening;
  };
  /**
   * One transaction, one request, and a promise that settles on the TRANSACTION's outcome - not the request's. A request can
   * succeed and its transaction still abort (a quota failure arrives exactly that way, and so does a commit failure), so
   * resolving on `req.onsuccess` would report a write the browser gave up on and the store would record a complete capture it
   * does not have. The request's result is kept and handed over when the transaction commits.
   */
  const run = async (storeName, mode, request, guarded) => { await ready(); return runOn(storeName, mode, request, guarded); };
  const runOn = (storeName, mode, request, guarded) => new Promise((resolve, reject) => {
    let tx;
    try {
      tx = guarded && storeName !== 'meta' ? db.transaction([storeName, 'meta'], mode) : db.transaction(storeName, mode);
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
    if (guarded) {
      // The seal is read INSIDE this transaction, before the write is queued; a seal aborts it, which discards the write.
      let sealReq;
      try { sealReq = tx.objectStore('meta').get(SEAL_ID); } catch (e) { fail(e); return; }
      sealReq.onsuccess = () => {
        if (sealReq.result === undefined || sealReq.result === null) return;
        fail(sealedError());
        try { tx.abort(); } catch { /* already finished */ }
      };
      sealReq.onerror = () => fail(sealReq.error || new Error('indexeddb: the seal read failed'));
    }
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
      if (store === 'meta' && key === SEAL_ID) return null;
      const value = await run(store, 'readonly', (s) => s.get(key));
      return value === undefined ? null : value;
    },
    async put(store, value) {
      if (value && value.id === SEAL_ID) throw Object.assign(new Error('that id is reserved for the seal'), { code: 'reserved' });
      await run(store, 'readwrite', (s) => s.put(value), true);
      return value && value.id;
    },
    async del(store, key) {
      if (key === SEAL_ID) throw Object.assign(new Error('that id is reserved for the seal'), { code: 'reserved' });
      await run(store, 'readwrite', (s) => s.delete(key), true);
    },
    async all(store) {
      const value = await run(store, 'readonly', (s) => s.getAll());
      const rows = Array.isArray(value) ? value : [];
      return store === 'meta' ? rows.filter((r) => !(r && r.id === SEAL_ID)) : rows;
    },
    /** Is the seal there? */
    async sealed() { return (await run('meta', 'readonly', (s) => s.get(SEAL_ID))) !== undefined; },
    /** Write the seal (not itself refused by the seal). Writers that checked before this commits are ordered before it. */
    async seal() { await run('meta', 'readwrite', (s) => s.put({ id: SEAL_ID, at: Date.now() })); },
    async unseal() { await run('meta', 'readwrite', (s) => s.delete(SEAL_ID)); },
    close() {
      byCaller = true;
      try { db.close(); } catch { /* already closed */ }
    },
  });
}
