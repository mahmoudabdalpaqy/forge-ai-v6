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

export { openImportGate, webStore } from './import-gate.js';
export { mountImportEntry } from './import-ui.js';
export { renderCopyStatus, copyTime } from './copy-status-ui.js';
export { materialise } from './materialise.js';
export { planImport } from './import-v5.js';
export { createDualWriter } from './dual-write.js';
export { runImport, sweepStage, STAGE_PREFIX } from './import-run.js';
export { verifyStore, readMarker, parseMarker, writeMarker, markerPayload, projectIsGone, IMPORT_MARKER_KEY } from './read-source.js';
export { openKeyStore, memoryKeyStore, KeyStoreError } from './key-store.js';
export { openStoredJournal, openArtifacts, openManifests, RunRecordError, MANIFEST_COUNTER_KEY, JOURNAL_KEY, ARTIFACT_PREFIX, ARTIFACT_INDEX_KEY, MANIFEST_PREFIX } from './run-record.js';

const IDB_NAME = 'forge-p8';
const IDB_STORE = 'images';
/** How long a failed flush waits before trying again. Fixed, and stated in the failed-flush banner's own words. */
const RETRY_MS = 5000;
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

const OPFS_DIR = 'forge-p8';

/** The OPFS directory, or null when this browser has no Origin Private File System. Null is a supported answer, not an error. */
async function opfsDir() {
  const nav = G['navigator'];
  if (!nav || !nav.storage || typeof nav.storage.getDirectory !== 'function') return null;
  try {
    const root = await nav.storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch { return null; }
}

async function opfsReadFile(dir, fileName) {
  let file;
  try {
    const handle = await dir.getFileHandle(fileName);
    file = await handle.getFile();
  } catch (err) {
    if (err && err.name === 'NotFoundError') return null;
    throw new PersistenceError('image-read-failed', `reading ${fileName} from the origin private file system failed: ${err && err.message}`);
  }
  return new Uint8Array(await file.arrayBuffer());
}

async function opfsWriteFile(dir, fileName, bytes) {
  let writable;
  let created = false;
  try {
    try { await dir.getFileHandle(fileName); } catch { created = true; }
    const handle = await dir.getFileHandle(fileName, { create: true });
    writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
  } catch (err) {
    try { if (writable) await writable.abort(); } catch { /* the abort is best effort; the original error is the one to report */ }
    // A file this call created and could not fill is an empty husk under a real chunk name; take it away (best effort).
    if (created) { try { await dir.removeEntry(fileName); } catch { /* the size check on the next flush still catches it */ } }
    throw writeFailure(fileName, { error: err });
  }
}

/**
 * Delete the chunks neither the live manifest nor the previous one names. After the flip, never before.
 *
 * The rule that makes this safe is not "delete what nothing names" but "only when every manifest was read". If a manifest cannot
 * be listed, read or parsed, the sweep does not run at all: an unreadable manifest names nothing, and treating that as "these
 * chunks are unreachable" would delete the image. A skipped sweep is a leak; a wrong sweep is lost work.
 */
async function opfsCompact(dir) {
  let names;
  try { names = await opfsNames(dir); } catch { return 0; }
  const live = new Set();
  for (const fileName of names.filter((f) => f.endsWith('.manifest') || f.endsWith('.manifest.prev'))) {
    let bytes;
    try { bytes = await opfsReadFile(dir, fileName); } catch { return 0; }
    if (!bytes) continue;
    let m;
    try { m = JSON.parse(new (G['TextDecoder'])().decode(bytes)); } catch { return 0; }
    if (m && Array.isArray(m.chunks)) for (const k of m.chunks) live.add(`chunk-${k}`);
  }
  let swept = 0;
  for (const fileName of names) {
    if (!fileName.startsWith('chunk-') || live.has(fileName)) continue;
    try { await dir.removeEntry(fileName); swept += 1; } catch { /* a chunk that will not delete is a leak, not a wrong image */ }
  }
  return swept;
}

async function opfsReadImage(dir, name) {
  const manifestBytes = await opfsReadFile(dir, `${name}.manifest`);
  if (!manifestBytes) return null;
  let manifest;
  try { manifest = JSON.parse(new (G['TextDecoder'])().decode(manifestBytes)); } catch (err) {
    throw new PersistenceError('image-read-failed', `the manifest is not readable: ${err && err.message}`);
  }
  if (!manifest || !Array.isArray(manifest.chunks) || !manifest.chunks.length) return null;
  const parts = [];
  for (const key of manifest.chunks) {
    const part = await opfsReadFile(dir, `chunk-${key}`);
    if (!part) throw new PersistenceError('image-torn', `chunk ${key} is missing; the image is incomplete and will not be used`);
    parts.push(part);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function opfsNames(dir) {
  const names = [];
  for await (const [fileName] of dir.entries()) names.push(fileName);
  return names;
}

async function opfsWriteImage(dir, name, bytes) {
  const keys = [];
  let written = 0;
  for (const chunk of splitChunks(bytes)) {
    const key = chunkKey(chunk);
    keys.push(key);
    const fileName = `chunk-${key}`;
    let exists = false;
    // "The name exists" is not "the chunk is whole": a write that failed (disk full) leaves an empty or short file under this very
    // name, and the same bytes give the same name on the retry. Only a file of the right length is trusted; anything else is rewritten.
    try { const f = await (await dir.getFileHandle(fileName)).getFile(); exists = f.size === chunk.length; } catch { exists = false; }
    if (exists) continue;
    await opfsWriteFile(dir, fileName, chunk);
    written += 1;
  }
  // Keep the manifest we are about to replace for one generation, so a read that started before this flip can still finish.
  const previous = await opfsReadFile(dir, `${name}.manifest`);
  if (previous) await opfsWriteFile(dir, `${name}.manifest.prev`, previous);
  // The pointer is one small write, after every chunk: a reader sees the old manifest or the new one, never a mixture.
  const manifest = new (G['TextEncoder'])().encode(JSON.stringify({ chunks: keys, at: Date.now(), bytes: bytes.length }));
  await opfsWriteFile(dir, `${name}.manifest`, manifest);
  const swept = await opfsCompact(dir);
  return { chunks: keys.length, written, swept };
}

/**
 * Ask storage whether it can take a write at all (ADR-P8-08 §4: `storage-too-small` is decided at open, not at the first
 * flush). A tiny put is the only question the browser answers honestly, and the answer is on the handle before the user types.
 */
export async function probeStorage() {
  const dir = await opfsDir();
  if (dir) {
    try {
      await opfsWriteFile(dir, 'storage-probe', new (G['TextEncoder'])().encode('probe'));
      return 'ok';
    } catch (err) {
      if (err && err.code === 'storage-too-small') return 'too-small';
      throw new PersistenceError('storage-probe-failed', `the storage probe failed: ${err && err.message}`);
    }
  }
  const db = await openIdb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ at: Date.now() }, 'storage-probe');
      tx.oncomplete = () => resolve(undefined);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
      tx.onerror = () => reject(tx.error || new Error('failed'));
    });
    return 'ok';
  } catch (err) {
    if (err && err.name === 'QuotaExceededError') return 'too-small';
    throw new PersistenceError('storage-probe-failed', `the storage probe failed: ${err && err.message}`);
  } finally { db.close(); }
}

/** A content address for a chunk: FNV-1a over the bytes, twice with different offsets, as a 16-hex key. Fast, stable, and not a
 *  security hash - integrity is the checksum's job, this is only "have I already stored these bytes". */
export function chunkKey(bytes) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i]; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 + bytes[i]) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0'));
}

const CHUNK_BYTES = 1024 * 1024;

/** A write that failed, named. A quota refusal is its own state because the user can act on it: free space, or keep the file. */
export function writeFailure(what, tx) {
  const err = tx && tx.error;
  if (err && err.name === 'QuotaExceededError') return new PersistenceError('storage-too-small', `storage is full or too small for this image (writing ${what})`);
  return new PersistenceError('image-write-failed', `writing ${what} failed: ${err && err.message}`);
}

/** Split an image into fixed chunks. */
export function splitChunks(bytes) {
  const out = [];
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) out.push(bytes.subarray(i, Math.min(i + CHUNK_BYTES, bytes.length)));
  return out;
}

/**
 * Read the image the pointer names. The manifest is one small record listing the ordered chunk keys; a chunk that is missing is
 * a torn read and refuses, because half an image is worse than none.
 */
export async function readImage(name) {
  const dir = await opfsDir();
  if (dir) return opfsReadImage(dir, name);
  return idbReadImage(name);
}

/**
 * Delete the chunk keys neither the live manifest nor the previous one names. After the flip, never before.
 *
 * Same rule as the OPFS sweep: if any manifest cannot be read or parsed, nothing is deleted, because an unreadable manifest names
 * nothing and would make the whole image look unreachable.
 */
async function idbCompact() {
  const db = await openIdb();
  try {
    const allKeys = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(writeFailure('the sweep', tx));
    });
    const live = new Set();
    const manifestKeys = allKeys.filter((k) => String(k).endsWith(':manifest') || String(k).endsWith(':manifest.prev'));
    for (const manifestKey of manifestKeys) {
      const manifest = await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(manifestKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(undefined);
      });
      if (manifest === undefined) return 0;   // could not read it: refuse to sweep
      if (!manifest) continue;                // absent: names nothing
      if (!Array.isArray(manifest.chunks)) return 0; // not a manifest we understand: refuse to sweep
      for (const k of manifest.chunks) live.add(`chunk:${k}`);
    }
    const dead = allKeys.filter((k) => String(k).startsWith('chunk:') && !live.has(String(k)));
    if (!dead.length) return 0;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      for (const k of dead) tx.objectStore(IDB_STORE).delete(k);
      tx.oncomplete = () => resolve(undefined);
      tx.onabort = () => reject(writeFailure('the sweep', tx));
      tx.onerror = () => reject(writeFailure('the sweep', tx));
    });
    return dead.length;
  } finally { db.close(); }
}

async function idbReadImage(name) {
  const db = await openIdb();
  try {
    const manifest = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(`${name}:manifest`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(new PersistenceError('image-read-failed', `reading the manifest failed: ${req.error && req.error.message}`));
    });
    if (!manifest || !Array.isArray(manifest.chunks) || !manifest.chunks.length) return null;
    const parts = [];
    for (const key of manifest.chunks) {
      const part = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(`chunk:${key}`);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(new PersistenceError('image-read-failed', `reading chunk ${key} failed: ${req.error && req.error.message}`));
      });
      if (!part) throw new PersistenceError('image-torn', `chunk ${key} is missing; the image is incomplete and will not be used`);
      parts.push(new Uint8Array(part));
    }
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  } finally { db.close(); }
}

/**
 * Write the image as content-addressed chunks and flip the pointer last (ADR-P8-08 §4). Only chunks whose bytes changed are
 * written, so a flush costs the image plus its dirty chunks instead of twice the image - which is what makes a project at the
 * 24 MiB cap fit where a single whole-image put would not.
 */
export async function writeImage(name, bytes) {
  const dir = await opfsDir();
  if (dir) return opfsWriteImage(dir, name, bytes);
  return idbWriteImage(name, bytes);
}

async function idbWriteImage(name, bytes) {
  const db = await openIdb();
  try {
    const keys = [];
    let written = 0;
    for (const chunk of splitChunks(bytes)) {
      const key = chunkKey(chunk);
      keys.push(key);
      const exists = await new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getKey(`chunk:${key}`);
        req.onsuccess = () => resolve(!!req.result);
        req.onerror = () => resolve(false);
      });
      if (exists) continue;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(chunk, `chunk:${key}`);
        tx.oncomplete = () => resolve(undefined);
        tx.onabort = () => reject(writeFailure(`chunk ${key}`, tx));
        tx.onerror = () => reject(writeFailure(`chunk ${key}`, tx));
      });
      written += 1;
    }
    // Keep the manifest we are about to replace for one generation, so a read that started before this flip can still finish.
    const previousManifest = await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(`${name}:manifest`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    if (previousManifest) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(previousManifest, `${name}:manifest.prev`);
        tx.oncomplete = () => resolve(undefined);
        tx.onabort = () => reject(writeFailure('the previous manifest', tx));
        tx.onerror = () => reject(writeFailure('the previous manifest', tx));
      });
    }
    // The pointer is one small put: a reader sees either the old manifest or the new one, never a mixture.
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ chunks: keys, at: Date.now(), bytes: bytes.length }, `${name}:manifest`);
      tx.oncomplete = () => resolve(undefined);
      tx.onabort = () => reject(writeFailure('the manifest', tx));
      tx.onerror = () => reject(writeFailure('the manifest', tx));
    });
    const swept = await idbCompact();
    return { chunks: keys.length, written, swept };
  } finally { db.close(); }
}

/**
 * The two vendor scripts are not in index.html any more: a first visit that never opens a project must not pull 960 KB of
 * engine. They are appended here, in order, the first time the engine is actually needed, and awaited before the globals are
 * read. No fetch of the wasm itself: the bytes still come from the base64 asset (ADR-P8-08 §2), and the loader is still
 * always called with wasmBinary.
 * @param {any} w the global object
 */
function ensureEngineScripts(w) {
  if (typeof w['initSqlJs'] === 'function' && typeof w['__forgeSqliteWasmBase64'] === 'string') return Promise.resolve();
  const doc = w['document'];
  if (!doc || typeof doc.createElement !== 'function') return Promise.resolve(); // no page: the caller supplies the engine
  const load = (src) => new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = src;
    s.async = false;
    s.onload = () => resolve(undefined);
    s.onerror = () => reject(new PersistenceError('engine-not-loaded', 'could not load ' + src));
    (doc.head || doc.documentElement).appendChild(s);
  });
  return load('vendor/sqlite/sql-wasm.js').then(() => load('vendor/sqlite/sql-wasm-b64.js'));
}

/** The wasm engine, from the two vendor scripts the page loads on demand. No fetch: the bytes come from the base64 asset (ADR-P8-08 §2). */
async function loadEngine() {
  const w = /** @type {any} */ (globalThis);
  await ensureEngineScripts(w);
  const initSqlJs = w['initSqlJs'];
  const b64 = w['__forgeSqliteWasmBase64'];
  if (typeof initSqlJs !== 'function') throw new PersistenceError('engine-not-loaded', 'the sql.js loader script is not on the page');
  if (typeof b64 !== 'string' || !b64) throw new PersistenceError('engine-not-loaded', 'the base64 wasm asset is not on the page');
  const decode = /** @type {any} */ (globalThis)['atob'];
  if (typeof decode !== 'function') throw new PersistenceError('engine-not-loaded', 'atob is not available to decode the asset');
  const binary = Uint8Array.from(decode(b64), (c) => c.charCodeAt(0));
  // wasmBinary is the parameter that makes the loader skip its own fetch. The census baseline depends on this being the only
  // init call, and the slice-2 test asserts it.
  // An engine that cannot start is the same state as one that never loaded, and it has to carry a name: the rejection here is a raw
  // CompileError out of the wasm runtime (tests/browser/recovery-faults.playwright.mjs case 2 measured exactly that), and an unnamed
  // failure is one the app cannot tell apart from a bug or answer with a sentence.
  let SQL;
  try {
    SQL = await initSqlJs({ wasmBinary: binary });
  } catch (err) {
    throw new PersistenceError('engine-not-loaded', 'the wasm engine did not start: ' + String((err && err.message) || err));
  }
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
      // The launcher refuses to move anything without a real browser lock; it reads this off the handle, never guesses it.
      lockMechanism: lock.mechanism,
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
      onFlushFailure: () => () => {},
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
  // Decided at open, not at the first flush (ADR-P8-08 §4): the user should learn it before typing, not after.
  const storage = await probeStorage();
  const backend = (await opfsDir()) ? 'opfs' : 'idb';

  let inTransaction = false;
  let timer = null;
  let writesSinceFlush = 0;
  const failureListeners = new Set();
  const notifyFailure = (state) => { for (const cb of failureListeners) { try { cb(state); } catch { /* a listener that throws is not a reason to fail the flush */ } } };
  let flushing = null;         // the flush in flight, so a burst of writes cannot start a second one
  let retryTimer = null;       // armed while a flush is failing, so a save recovers without anyone calling flush()
  let failure = storage === 'too-small'
    ? { code: 'storage-too-small', ar: STRINGS.tooSmallAr, en: STRINGS.tooSmallEn, message: 'storage refused a write at open' }
    : null;                      // the named failed-flush state; writes refuse while it is set
  let closed = false;
  let closing = false;
  let closePromise = null;

  async function flushNow() {
    if (closed) return;
    if (inTransaction) throw new PersistenceError('flush-in-transaction', 'export() cannot run inside an open write transaction');
    // One flush at a time. A burst of writes can trigger several flushes; running them concurrently makes two writers race over
    // the same chunk files, and the loser's chunks disappear while the winner's manifest still names them - a torn image with no
    // error. The 24 MiB gate found this: 25 chunks named, 18 on disk. A request that arrives while one is in flight runs AFTER
    // it, not instead of it: joining would return before the writes made since the first flush started were captured, which is
    // the other half of what the gate showed (19 of 24 rows back after the reload).
    if (timer) { clearT(timer); timer = null; }
    const previous = flushing ? flushing.catch(() => {}) : Promise.resolve();
    const mine = previous.then(async () => {
    const bytes = db.export();            // the committed image; nothing uncommitted can be in it
    try {
      await writeImage(name, bytes);
      writesSinceFlush = 0;
      failure = null;
      if (retryTimer) { clearT(retryTimer); retryTimer = null; }
      notifyFailure(null);
    } catch (err) {
      const tooSmall = err && err.code === 'storage-too-small';
      failure = {
        code: err.code || 'flush-failed',
        ar: tooSmall ? STRINGS.tooSmallAr : STRINGS.notSavedAr,
        en: tooSmall ? STRINGS.tooSmallEn : STRINGS.notSavedEn,
        message: String(err && err.message),
      };
      notifyFailure(failure);   // the banner goes up, in the language on screen
      armRetry();               // and a timer is armed, so the state can clear without anyone calling flush()
      throw err;
    }
    });
    flushing = mine;
    try { return await mine; } finally { if (flushing === mine) flushing = null; }
  }

  /**
   * Retry a failed flush on a timer. This is what makes the failed state recoverable by a user: while `failure` is set, exec() and
   * transaction() refuse, so no write can arm the normal flush timer, and without this the only way out was something calling
   * flush() by hand - which a user cannot do. Five seconds, fixed, no backoff: the usual cause is that storage is full, the fix is
   * the user freeing space, and a constant cadence is a behaviour that can be explained ("it tries again every five seconds")
   * rather than a schedule that changes as it fails. Each attempt is one small write. If it keeps failing the banner stays up and
   * writes stay refused, and nothing is lost from the page: the work is still in memory and can be exported.
   */
  function armRetry() {
    if (retryTimer || closed) return;
    retryTimer = setT(() => { retryTimer = null; flushNow().catch(() => {}); }, RETRY_MS);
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
    /** Listen for the flush state changing: a failure, or the recovery after one. Auto-flush failures arrive here too, which is
     *  the path a user actually hits - a write that triggers the flush, not a flush anyone asked for. */
    onFlushFailure(cb) {
      if (typeof cb !== 'function') throw new PersistenceError('listener-required', 'onFlushFailure needs a function');
      failureListeners.add(cb);
      if (failure) cb(failure);
      return () => failureListeners.delete(cb);
    },
    /** What open-time storage said. 'too-small' is the state the shell shows before the user types. */
    get storage() { return storage; },
    get backend() { return backend; },
    exec(sql, params) {
      if (closed || closing) throw new PersistenceError('closed', 'the database handle is closed');
      if (failure) throw new PersistenceError(failure.code, `${failure.en} / ${failure.ar}`);
      const out = params === undefined ? db.exec(sql) : db.exec(sql, params);
      schedule();
      return out;
    },
    transaction(fn) {
      if (closed || closing) throw new PersistenceError('closed', 'the database handle is closed');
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
    /**
     * Closing is three states, not two. `closing` is set FIRST and refuses every write with 'closed' for the whole of the last flush: a write
     * accepted between the export and db.close() was accepted with no error and lost. Then the flush, then `closed`.
     * A flush that fails at close THROWS to the caller (after the handle is torn down and flushFailure and the listeners have been told):
     * close() is the last chance for those writes and there is no retry timer on a closed handle, so a caller that awaits close() must be
     * able to tell it did not land. Throwing, not a status, so an unawaited-result caller cannot mistake silence for success.
     */
    close() {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        if (timer) { clearT(timer); timer = null; }
        let lost = null;
        try { await flushNow(); } catch (err) { lost = err; }
        closed = true;
        try { db.close(); } catch { /* already closed */ }
        lock.release();
        if (lost) throw lost;
      })();
      return closePromise;
    },
  };
  return handle;
}
export { listBackups, restoreBackup, removeBackup, runFold, abortFold, checkRollback, mapRecord, canonicalJson, recordChecksum, storeChecksum, FoldError, FOLD_STORES, FOLD_KEYS, SNAPSHOT_PREFIX } from './snapshot-fold.js';
export { keyStoreTarget } from './snapshot-fold-targets.js';
export { renderBackupPanel, refusalOf, REFUSAL_REASONS, retentionWarning, RETENTION_LINE_BYTES } from './backup-ui.js';
export { sha256 as backupHash } from '../planning-ui/sha256.js';
export { createFoldLauncher, stepFailureSentence, sentenceOf as foldSentenceOf } from './fold-launcher.js';
export { mountFoldPanel } from './fold-panel.js';
export { readKeptCopy, keptCopyPayload, mountKeptCopyPanel, KEPT_PREFIX } from './kept-copy.js';
export { planRestore, restoreKeptCopy, restoreTarget, beforeRestoreName, WORK_KEYS } from './kept-restore.js';
export { writerOf } from './lock.js';
