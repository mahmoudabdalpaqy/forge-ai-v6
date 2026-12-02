// packages/persistence/lock.js
// One instance at a time (ADR-P8-08 §3). Two tabs each hold their own database in wasm memory, and a whole-image flush is
// last-writer-wins, so a second read-write tab silently loses the first tab's writes. The fix is an exclusive named lock taken
// at open and HELD for the session.
//
// The second tab is not refused: it opens read-only, says so, and waits on the lock so it takes over by itself when the first
// tab closes. A second window that has to be reloaded by hand is a dead window the user has to notice.
//
// navigator.locks is absent from some file:// contexts. There the lock is unavailable and openDatabase falls back to the
// heartbeat row in the image (see index.js), which is a weaker but real detector; this module says which one is in force so a
// caller never has to guess.

export const LOCK_PREFIX = 'forge-db:';

/**
 * Take (or wait for) the instance lock.
 * @param {string} name the database name
 * @returns {Promise<{mode:'read-write'|'read-only', reason:string|null, release:()=>void, whenWritable:Promise<void>, mechanism:'navigator.locks'|'none'}>}
 */
export async function acquireInstanceLock(name) {
  const key = LOCK_PREFIX + name;
  // The globals are read through a cast, not as bare identifiers: a declared global passes tsc and still fails eslint no-undef.
  const nav = /** @type {any} */ (globalThis)['navigator'];
  const locks = nav && nav.locks ? nav.locks : undefined;
  if (!locks || typeof locks.request !== 'function') {
    // No lock API: the caller gets read-write and the heartbeat check in index.js is what stands between two tabs.
    return { mode: 'read-write', reason: null, release: () => {}, whenWritable: Promise.resolve(), mechanism: 'none' };
  }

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
