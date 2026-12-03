// The fold's source over a REAL IndexedDB (the old snapshot database), so the fold can run on the real thing and not only on the
// model in snapshot-fold-targets.js. It is a source in the sense snapshot-fold.js defines: readStore, exists, probe, isSealed,
// writeSeal, clearSeal, isEmptied and deleteDatabase. Not wired to the app.
//
// The delete is the hole this closes. IndexedDB cannot check-then-delete atomically from outside, but a version-change transaction
// is exclusive: no other transaction on the database runs while it does. So `deleteDatabase({verify})` opens the database one
// version higher and, INSIDE that exclusive step, reads every store, runs the fold's own check (`verify`, synchronous) and only if
// nothing changed deletes the object stores. A write from any tab, even one that never looks at the seal, either committed before
// that step (and is seen by `verify`, which refuses) or is queued behind it and finds no store. The database itself is then
// deleted. A crash between the two leaves an emptied database, which the fold treats as a finished copy once fold.complete exists.
//
// Limits, named: `probe()` cannot enumerate open connections, so it answers 'ok'; an open connection in another tab shows up as a
// blocked version change, which is reported as 'blocked' and cancelled (a blocked request cannot be withdrawn, so when it later
// runs it aborts itself). A page that still holds its own adapter open reports it through `appConnectionOpen` and the fold is refused before it starts. A blocked deleteDatabase request, by contrast, stays queued in the browser and runs when the other tab
// closes; that is safe here because it is only issued after fold.complete and the verified, emptied state.

import { openSnapshotDb, SEAL_ID, DB_NAME, STORE_NAMES as FOLD_STORE_NAMES } from './idb.js';

/** @param {{indexedDB?: any, name?: string, appConnectionOpen?: () => boolean}} [input] */
export function idbFoldSource(input) {
  const i = input || {};
  const factory = i.indexedDB || /** @type {any} */ (globalThis).indexedDB;
  const name = i.name || DB_NAME;
  const hooks = { afterEmpty: null };
  // True while THIS page still holds an adapter open on the old database. An open connection blocks the version change and a blocked
  // request stays queued in the browser, so the fold is not started at all while the page's own connection is open (probe says blocked).
  const appConnectionOpen = typeof i.appConnectionOpen === 'function' ? i.appConnectionOpen : () => false;

  const listed = async () => {
    if (typeof factory.databases !== 'function') throw Object.assign(new Error('this browser cannot list databases'), { code: 'fold:source-unsupported' });
    return (await factory.databases()).find((d) => d.name === name) || null;
  };
  const rawOpen = () => new Promise((resolve, reject) => {
    const req = factory.open(name); // no version: whatever it is now, and never an upgrade
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('open failed'));
    req.onblocked = () => reject(new Error('open blocked'));
  });
  const emptied = async () => { const d = await rawOpen(); try { return d.objectStoreNames.length === 0; } finally { d.close(); } };
  const withAdapter = async (fn) => {
    const db = await openSnapshotDb({ indexedDB: factory, name, version: (await listed()).version });
    if (!db) throw new Error('the old snapshot database cannot be opened');
    try { return await fn(db); } finally { db.close(); }
  };

  return {
    hooks,
    async exists() { return !!(await listed()); },
    async probe() { return appConnectionOpen() ? 'blocked' : 'ok'; },
    async readStore(store) { return withAdapter((db) => db.all(store)); },
    async isEmptied() { return (await listed()) ? emptied() : false; },
    async isSealed() { return (await emptied()) ? true : withAdapter((db) => db.sealed()); },
    async writeSeal() { if (!(await emptied())) await withAdapter((db) => db.seal()); },
    async clearSeal() { await withAdapter((db) => db.unseal()); },
    async deleteDatabase(opts) {
      const info = await listed();
      if (!info) return 'absent';
      const verify = opts && typeof opts.verify === 'function' ? opts.verify : null;
      const step = await new Promise((resolve, reject) => {
        let cancelled = false; let settled = false; let changed = null; let failure = null; let unknownFound = null; let keptUnknown = false;
        const done = (fn) => { if (!settled) { settled = true; fn(); } };
        const req = factory.open(name, info.version + 1);
        req.onblocked = () => { cancelled = true; done(() => resolve('blocked')); };
        req.onupgradeneeded = () => {
          const db = req.result; const tx = req.transaction;
          if (cancelled) { try { tx.abort(); } catch { /* done */ } return; }
          const names = [...db.objectStoreNames];
          if (names.length === 0) return;
          const all = {}; let left = names.length;
          const finish = () => {
            // A store the fold does not know holding any record is somebody's data the fold never copied: refuse, never delete it.
            const unknown = names.filter((n) => !FOLD_STORE_NAMES.includes(n) && all[n].length > 0);
            if (unknown.length && !(opts && opts.keepUnknown)) { unknownFound = unknown; try { tx.abort(); } catch { /* done */ } return; }
            keptUnknown = unknown.length > 0;
            try { changed = verify ? verify(all) : []; } catch (e) { failure = e; try { tx.abort(); } catch { /* done */ } return; }
            if (changed.length) { try { tx.abort(); } catch { /* done */ } return; }
            // The fold's own stores go; a store it does not know, when the person chose to keep it, stays with its data.
            for (const n of names) if (!keptUnknown || FOLD_STORE_NAMES.includes(n)) db.deleteObjectStore(n);
          };
          for (const n of names) {
            const r = tx.objectStore(n).getAll();
            r.onsuccess = () => { all[n] = n === 'meta' ? r.result.filter((x) => !(x && x.id === SEAL_ID)) : r.result; left -= 1; if (left === 0) finish(); };
          }
        };
        req.onsuccess = () => { req.result.close(); done(() => resolve(keptUnknown ? 'kept-unknown' : 'emptied')); };
        req.onerror = () => done(() => { if (failure) reject(failure); else if (unknownFound) resolve({ unknown: unknownFound }); else if (changed && changed.length) resolve({ changed }); else reject(req.error || new Error('version change failed')); });
      });
      if (step === 'blocked' || step === 'kept-unknown' || (step && typeof step === 'object')) return step;
      if (hooks.afterEmpty) await hooks.afterEmpty();
      return new Promise((resolve, reject) => {
        const d = factory.deleteDatabase(name);
        d.onsuccess = () => resolve('deleted');
        d.onblocked = () => resolve('blocked');
        d.onerror = () => reject(d.error || new Error('delete failed'));
      });
    },
  };
}
