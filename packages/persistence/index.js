// packages/persistence/index.js
// The entry point the rest of the app opens the database through. Slice 2 grows here; this file already owns the three things
// that decide whether the layer is honest:
//
//   1. ONE INSTANCE. An exclusive named lock, taken at open and held for the session (lock.js, ADR-P8-08 §3). A second tab
//      opens read-only, says so in both languages, and waits so it takes over by itself when the first closes.
//   2. ONE IMAGE. sql.js keeps the whole database in wasm memory; the device holds one image. Reads come from the image at
//      open, writes go to memory, and a flush exports the committed image and writes it.
//   3. A BOUNDED FLUSH. 250 ms coalescing while visible, plus a write-count trigger that does not depend on a timer (a hidden
//      tab's timers are throttled to about a minute, so a timer is not a bound there). export() is refused inside an open write
//      transaction, and the flush is sequenced after the commit.
//
// What this file does NOT claim yet, and must not appear to: there is no schema and no migration runner at this commit, no
// OPFS path, and the file:// quota is unmeasured (it is a slice-2 measurement, ADR-P8-08 §4).

import { acquireInstanceLock } from './lock.js';
import { secondInstanceState, STRINGS } from './strings.js';

// Browser globals are read through a cast, never as bare identifiers: a declared global passes tsc and still fails eslint
// no-undef, and the timers here are on the flush's hot path so they are bound once.
const G = /** @type {any} */ (globalThis);
const setT = /** @type {any} */ (G['setTimeout']).bind(G);
const clearT = /** @type {any} */ (G['clearTimeout']).bind(G);

const IDB_NAME = 'forge-p8';
const IDB_STORE = 'images';
const DEFAULT_FLUSH_MS = 250;
const DEFAULT_WRITE_TRIGGER = 20;

/** A named failure, so a caller can tell "the device refused" from "the code is wrong". */
export class PersistenceError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'PersistenceError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    const req = /** @type {any} */ (G['indexedDB']).open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new PersistenceError('image-open-failed', `indexedDB.open failed: ${req.error && req.error.message}`));
    req.onblocked = () => reject(new PersistenceError('image-open-blocked', 'another connection holds the image database open at an older version'));
  });
}

async function readImage(name) {
  const db = await openIdb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(name);
      req.onsuccess = () => resolve(req.result ? new Uint8Array(req.result) : null);
      req.onerror = () => reject(new PersistenceError('image-read-failed', `reading the image failed: ${req.error && req.error.message}`));
    });
  } finally { db.close(); }
}

async function writeImage(name, bytes) {
  const db = await openIdb();
  try {
    await new Promise((/** @type {(value?:any)=>void} */ resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(bytes, name);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(new PersistenceError('image-write-failed', `writing the image was aborted: ${tx.error && tx.error.message}`));
      tx.onerror = () => reject(new PersistenceError('image-write-failed', `writing the image failed: ${tx.error && tx.error.message}`));
    });
  } finally { db.close(); }
}

/** The wasm engine, from the two vendor scripts the page loads. No fetch: the bytes come from the base64 asset (ADR-P8-08 §2). */
async function loadEngine() {
  const w = /** @type {any} */ (globalThis);
  const initSqlJs = w['initSqlJs'];
  const b64 = w['__forgeSqliteWasmBase64'];
  if (typeof initSqlJs !== 'function') throw new PersistenceError('engine-not-loaded', 'the sql.js loader script is not on the page');
  if (typeof b64 !== 'string' || !b64) throw new PersistenceError('engine-not-loaded', 'the base64 wasm asset is not on the page');
  const decode = /** @type {any} */ (globalThis)['atob'];
  if (typeof decode !== 'function') throw new PersistenceError('engine-not-loaded', 'atob is not available to decode the asset');
  const binary = Uint8Array.from(decode(b64), (c) => c.charCodeAt(0));
  // wasmBinary is the parameter that makes the loader skip its own fetch. The census baseline depends on this being the only
  // init call, and the slice-2 test asserts it.
  const SQL = await initSqlJs({ wasmBinary: binary });
  return SQL;
}

/**
 * Open the database for this tab.
 * @param {{name?:string, flushMs?:number, writeTrigger?:number}} [options]
 * @returns {Promise<any>} a handle whose `mode` is `read-write` or `read-only`
 */
export async function openDatabase(options = {}) {
  const name = options.name || 'forge';
  const flushMs = options.flushMs || DEFAULT_FLUSH_MS;
  const writeTrigger = options.writeTrigger || DEFAULT_WRITE_TRIGGER;
  const lock = await acquireInstanceLock(name);

  if (lock.mode === 'read-only') {
    const state = secondInstanceState();
    let writable = null;
    const handle = {
      mode: 'read-only',
      reason: lock.reason,
      stateAr: state.ar,
      stateEn: state.en,
      hintAr: state.hintAr,
      hintEn: state.hintEn,
      // The takeover: this promise resolves once the lock is granted, and the handle then becomes the writable one.
      whenWritable: lock.whenWritable.then(async () => {
        writable = await openWritable(name, { flushMs, writeTrigger, lock });
        Object.assign(handle, writable, { tookOver: true });
        return handle;
      }),
      flush: async () => {},
      close: async () => {},
      exec: () => { throw new PersistenceError('read-only', 'this window is read-only while another window holds the database'); },
    };
    return handle;
  }

  return openWritable(name, { flushMs, writeTrigger, lock });
}

async function openWritable(name, { flushMs, writeTrigger, lock }) {
  const SQL = await loadEngine();
  const image = await readImage(name);
  const db = image && image.length ? new SQL.Database(image) : new SQL.Database();

  let inTransaction = false;
  let timer = null;
  let writesSinceFlush = 0;
  let failure = null;          // the named failed-flush state; writes refuse while it is set
  let closed = false;

  async function flushNow() {
    if (closed) return;
    if (inTransaction) throw new PersistenceError('flush-in-transaction', 'export() cannot run inside an open write transaction');
    if (timer) { clearT(timer); timer = null; }
    const bytes = db.export();            // the committed image; nothing uncommitted can be in it
    try {
      await writeImage(name, bytes);
      writesSinceFlush = 0;
      failure = null;
    } catch (err) {
      failure = { code: err.code || 'flush-failed', ar: STRINGS.notSavedAr, en: STRINGS.notSavedEn, message: String(err && err.message) };
      throw err;
    }
  }

  function schedule() {
    writesSinceFlush += 1;
    if (writesSinceFlush >= writeTrigger) { flushNow().catch(() => {}); return; }
    if (timer) return;
    timer = setT(() => { timer = null; flushNow().catch(() => {}); }, flushMs);
  }

  const handle = {
    mode: 'read-write',
    reason: null,
    db,
    lockMechanism: lock.mechanism,
    get flushFailure() { return failure; },
    exec(sql, params) {
      if (closed) throw new PersistenceError('closed', 'the database handle is closed');
      if (failure) throw new PersistenceError(failure.code, `${failure.en} / ${failure.ar}`);
      const out = params === undefined ? db.exec(sql) : db.exec(sql, params);
      schedule();
      return out;
    },
    transaction(fn) {
      if (failure) throw new PersistenceError(failure.code, `${failure.en} / ${failure.ar}`);
      db.exec('BEGIN');
      inTransaction = true;
      try {
        const result = fn(db);
        db.exec('COMMIT');
        inTransaction = false;
        schedule();
        return result;
      } catch (err) {
        inTransaction = false;
        try { db.exec('ROLLBACK'); } catch { /* the wasm already rolled back */ }
        throw err;
      }
    },
    flush: flushNow,
    async close() {
      closed = true;
      if (timer) { clearT(timer); timer = null; }
      try { await flushNow(); } catch { /* a failed flush on close is reported through flushFailure */ }
      db.close();
      lock.release();
    },
  };
  return handle;
}
