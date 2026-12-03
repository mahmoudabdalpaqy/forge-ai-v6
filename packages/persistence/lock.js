// packages/persistence/lock.js
// One instance at a time (ADR-P8-08 §3). Two tabs each hold their own database in wasm memory, and a whole-image flush is
// last-writer-wins, so a second read-write tab silently loses the first tab's writes. The fix is an exclusive named lock taken
// at open and HELD for the session.
//
// The second tab is not refused: it opens read-only, says so, and waits on the lock so it takes over by itself when the first
// tab closes. A second window that has to be reloaded by hand is a dead window the user has to notice.
//
// navigator.locks is absent from some file:// contexts. There the fallback is a HEARTBEAT OUTSIDE THE IMAGE - a timestamp in
// localStorage, refreshed while a tab holds the database. It must never be a row in the image: a heartbeat row would be a
// whole-image write from the second instance's own in-memory database, which is exactly the overwrite the lock exists to
// prevent, and a read-modify-write only narrows that race instead of closing it. The heartbeat has a staleness window, so a
// crashed tab cannot block the app forever.

export const LOCK_PREFIX = 'forge-db:';

/**
 * Take (or wait for) the instance lock.
 * @param {string} name the database name
 * @returns {Promise<{mode:'read-write'|'read-only', reason:string|null, release:()=>void, whenWritable:Promise<any>, mechanism:'navigator.locks'|'heartbeat'}>}
 */
export async function acquireInstanceLock(name) {
  const key = LOCK_PREFIX + name;
  // The globals are read through a cast, not as bare identifiers: a declared global passes tsc and still fails eslint no-undef.
  const nav = /** @type {any} */ (globalThis)['navigator'];
  const locks = nav && nav.locks ? nav.locks : undefined;
  if (!locks || typeof locks.request !== 'function') return /** @type {any} */ (heartbeatLock(name));

  // ifAvailable first: it answers "is anyone holding it" without queueing, which is what makes the second tab's state
  // immediate rather than a hang.
  const held = await new Promise((resolve) => {
    locks.request(key, { ifAvailable: true }, (lock) => {
      resolve(lock || null);
      if (lock) return new Promise(() => {}); // hold forever; the page's lifetime is the session
    }).catch(() => resolve(null));
  });

  if (held) {
    // The lock is held by this tab for the session: the callback above returned a promise that never settles, which is what
    // "held until the page goes away" looks like to the lock manager.
    return {
      mode: 'read-write',
      reason: null,
      release: () => {},
      whenWritable: Promise.resolve(),
      mechanism: 'navigator.locks',
    };
  }

  // Someone else holds it. Wait for the real grant; when it lands, this tab becomes the writable one.
  let grantResolve = null;
  const whenWritable = new Promise((r) => { grantResolve = r; });
  locks.request(key, { mode: 'exclusive' }, () => {
    if (grantResolve) grantResolve();
    return new Promise(() => {}); // hold it for this tab's lifetime now
  }).catch(() => {});

  return {
    mode: 'read-only',
    reason: 'another-window',
    release: () => {},
    whenWritable,
    mechanism: 'navigator.locks',
  };
}

// --- the lockless fallback: a heartbeat outside the image ------------------------------------------------------------------

export const HEARTBEAT_STALE_MS = 15000;
export const HEARTBEAT_BEAT_MS = 4000;

const G2 = /** @type {any} */ (globalThis);

function beatStore() {
  try { return G2['localStorage'] || null; } catch { return null; }
}

function readBeat(key) {
  const store = beatStore();
  if (!store) return null;
  const raw = store.getItem(key);
  const at = Number(raw);
  return Number.isFinite(at) && at > 0 ? at : null;
}

function writeBeat(key, at) {
  const store = beatStore();
  if (!store) return;
  try { store.setItem(key, String(at)); } catch { /* a full store is not a reason to open read-write */ }
}

function clearBeat(key) {
  const store = beatStore();
  if (!store) return;
  try { store.removeItem(key); } catch { /* nothing to clear */ }
}

/**
 * The fallback when there is no lock API: a heartbeat timestamp outside the image. A fresh beat means another tab holds the
 * database; a stale one means it died. The second tab stays read-only and waits for the beat to go stale, then takes over.
 * @param {string} name
 */
function heartbeatLock(name) {
  const key = 'forge-instance-beat:' + name;
  const now = () => Date.now();
  const beat = readBeat(key);
  if (beat !== null && now() - beat < HEARTBEAT_STALE_MS) {
    let resolveTakeover = null;
    const whenWritable = new Promise((r) => { resolveTakeover = r; });
    const tick = G2['setInterval'](() => {
      const b = readBeat(key);
      if (b === null || now() - b >= HEARTBEAT_STALE_MS) {
        G2['clearInterval'](tick);
        writeBeat(key, now());
        if (resolveTakeover) resolveTakeover();
      }
    }, HEARTBEAT_BEAT_MS);
    return { mode: 'read-only', reason: 'another-window', release: () => {}, whenWritable, mechanism: 'heartbeat' };
  }
  writeBeat(key, now());
  const tick = G2['setInterval'](() => writeBeat(key, now()), HEARTBEAT_BEAT_MS);
  return {
    mode: 'read-write',
    reason: null,
    release: () => { G2['clearInterval'](tick); clearBeat(key); },
    whenWritable: Promise.resolve(),
    mechanism: 'heartbeat',
  };
}

/**
 * D5: whether THIS window may write right now, read from the lock it holds and never cached from the moment of opening.
 * A window that opened read-only becomes the writer when `whenWritable` settles (the handle's `mode` still says read-only then),
 * and a window that released its lock is no longer the writer. Anything that is not a lock handle is not a writer.
 * @param {any} lock the handle `acquireInstanceLock` returned
 * @returns {{canWrite: () => boolean}}
 */
export function writerOf(lock) {
  let writable = !!lock && lock.mode === 'read-write';
  let released = false;
  if (lock && lock.mode !== 'read-write' && lock.whenWritable && typeof lock.whenWritable.then === 'function') {
    lock.whenWritable.then(() => { writable = true; }, () => {});
  }
  if (lock && typeof lock.release === 'function') {
    const inner = lock.release;
    lock.release = () => { released = true; return inner.call(lock); };
  }
  return { canWrite: () => writable && !released };
}
