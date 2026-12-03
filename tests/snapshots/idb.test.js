// P7 post-10, idea 3, slice 2: the IndexedDB adapter the snapshots really live in, against a fake IndexedDB that fails the way
// a browser fails - an open that errors or blocks, a write the browser refuses with a quota error that aborts its transaction.
// The fake is a stand-in for the browser's object, not a model of it: what it proves is that this adapter turns each of those
// outcomes into the one thing the store can handle (a rejection, or null at startup), and never into a silent success.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSnapshotDb, STORE_NAMES, DB_NAME, DB_VERSION } from '../../packages/snapshots/idb.js';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { sha256 } from '../../packages/planning-ui/sha256.js';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/**
 * A fake `indexedDB` factory. `openMode` picks how opening goes. `failPuts` is how many writes the browser refuses, each of
 * which aborts its transaction the way a quota failure does - `failKind: 'error'` reports the failure on the transaction without
 * aborting, and `abortAfterSuccess: n` lets the request succeed and then aborts the transaction, which is the case a request's
 * own `onsuccess` cannot see. `failIn` names the store those refusals happen in, and `failGets` is how many reads fail at the
 * request level. Every successful operation ends with the transaction's own `oncomplete`.
 */
function fakeIndexedDb(options) {
  const opts = options || {};
  const data = new Map(); // store name -> Map of id -> record
  const state = { opens: 0, transactions: 0, aborts: 0, errors: 0, completes: 0, closed: false, failPuts: opts.failPuts || 0, failGets: opts.failGets || 0, abortAfterSuccess: opts.abortAfterSuccess || 0 };

  const db = {
    objectStoreNames: { contains: (name) => data.has(name) },
    createObjectStore(name) { data.set(name, new Map()); return { name }; },
    close() { state.closed = true; },
    transaction(names, mode) {
      // A transaction may span several stores (the seal check reads `meta` inside a write to another store); the first is the primary.
      const name = Array.isArray(names) ? names[0] : names;
      state.transactions += 1;
      if (state.closed) throw Object.assign(new Error('InvalidStateError: the database is closed'), { name: 'InvalidStateError' });
      for (const n of [].concat(names)) if (!data.has(n)) throw Object.assign(new Error(`NotFoundError: no store ${n}`), { name: 'NotFoundError' });
      let pending = 0; let aborted = false; let finishing = false;
      const tx = { error: null, onabort: null, onerror: null, oncomplete: null, mode };
      const complete = () => {
        if (pending > 0 || aborted || finishing) return;
        finishing = true;
        state.completes += 1;
        setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
      };
      tx.abort = () => { aborted = true; state.aborts += 1; tx.error = null; for (const undo of undos.reverse()) undo(); setTimeout(() => { if (tx.onabort) tx.onabort(); }, 0); };
      const undos = [];
      const abort = (error) => {
        aborted = true;
        state.aborts += 1;
        tx.error = error;
        // The browser reports the abort on the transaction, after the request that caused it. Nothing else fires.
        setTimeout(() => { if (tx.onabort) tx.onabort(); }, 0);
      };
      /** One request: succeed, then complete the transaction - or hand the refusal to the caller's `fail`. */
      const op = (read, fail) => {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        pending += 1;
        setTimeout(() => {
          pending -= 1;
          if (aborted) return;
          // A `fail` hands back an Error to report on the request, 'handled' when it already reported the failure elsewhere
          // (an abort, or a transaction error), or nothing when there is no failure.
          const refused = fail ? fail() : null;
          if (refused) {
            if (refused !== 'handled') {
              req.error = refused;
              if (req.onerror) req.onerror();
            }
            return;
          }
          req.result = read();
          if (req.onsuccess) req.onsuccess();
          if (aborted) return;
          if (pending === 0 && state.abortAfterSuccess > 0 && (!opts.failIn || opts.failIn === name)) {
            state.abortAfterSuccess -= 1;
            // The write looked like it worked, and the transaction gave up anyway: no `oncomplete` ever comes.
            abort(Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' }));
            return;
          }
          complete();
        }, 0);
        return req;
      };
      const putRefusal = () => {
        if (!(state.failPuts > 0 && (!opts.failIn || opts.failIn === name))) return null;
        state.failPuts -= 1;
        const error = Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
        if (opts.failKind === 'error') {
          // A transaction that reports a failure without aborting: the request says nothing at all.
          state.errors += 1;
          if (tx.onerror) tx.onerror();
          return 'handled';
        }
        // A refused write does not report success first: the transaction aborts and that is all the caller hears.
        abort(error);
        return 'handled';
      };
      tx.objectStore = (which) => { const rows = data.get(which || name); return {
        get: (key) => op(() => clone(rows.get(key)), () => {
          if (!(state.failGets > 0)) return null;
          state.failGets -= 1;
          return Object.assign(new Error('DataError: the read failed'), { name: 'DataError' });
        }),
        put: (value) => op(() => { const prior = rows.get(value.id); undos.push(() => { if (prior === undefined) rows.delete(value.id); else rows.set(value.id, prior); }); rows.set(value.id, clone(value)); return value.id; }, putRefusal),
        delete: (key) => op(() => { rows.delete(key); return undefined; }),
        getAll: () => op(() => [...rows.values()].map(clone)),
      }; };
      return tx;
    },
  };

  const factory = {
    open(name, version) {
      state.opens += 1;
      if (opts.openMode === 'throw') throw Object.assign(new Error('SecurityError: storage is not allowed'), { name: 'SecurityError' });
      const req = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      setTimeout(() => {
        if (opts.openMode === 'error') { req.error = new Error('open failed'); if (req.onerror) req.onerror(); return; }
        if (opts.openMode === 'blocked') { if (req.onblocked) req.onblocked(); return; }
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    },
  };

  return { factory, state, data };
}

test('snapshots/idb: the four stores exist and a record round-trips through each', async () => {
  const { factory, state, data } = fakeIndexedDb();
  const db = await openSnapshotDb({ indexedDB: factory });
  assert.ok(db, 'the adapter opens');
  assert.deepEqual([...data.keys()].sort(), [...STORE_NAMES].sort());
  for (const name of STORE_NAMES) {
    assert.equal(await db.get(name, 'nope'), null, `${name}: a missing key reads as null, never undefined`);
    await db.put(name, { id: 'a', text: 'hello' });
    assert.deepEqual(await db.get(name, 'a'), { id: 'a', text: 'hello' });
    assert.deepEqual(await db.all(name), [{ id: 'a', text: 'hello' }]);
    await db.del(name, 'a');
    assert.equal(await db.get(name, 'a'), null);
    assert.deepEqual(await db.all(name), []);
  }
  assert.equal(state.opens, 1);
  assert.equal(state.transactions, STORE_NAMES.length * 7, 'one transaction per request, no batching');
});

test('snapshots/idb: the adapter asks for the name and version it was given, and closes when told', async () => {
  const { factory, state } = fakeIndexedDb();
  const asked = [];
  const spy = { open: (name, version) => { asked.push([name, version]); return factory.open(name, version); } };
  const db = await openSnapshotDb({ indexedDB: spy });
  assert.deepEqual(asked, [[DB_NAME, DB_VERSION]]);
  db.close();
  assert.equal(state.closed, true);
  // A request after close rejects rather than hanging: the caller sees the failure, not a promise that never settles.
  await assert.rejects(() => db.get('meta', 'x'), /closed|InvalidState/);
});

test('snapshots/idb: a write the browser refuses rejects with the browser\'s own error and stores nothing', async () => {
  const { factory, state, data } = fakeIndexedDb({ failPuts: 1 });
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.put('blobs', { id: 'b1', text: 'x' }), (e) => e && e.name === 'QuotaExceededError');
  assert.equal(state.aborts, 1);
  assert.equal(data.get('blobs').size, 0, 'a refused write leaves nothing behind');
  // And the adapter is still usable: one refused write is not a broken database.
  await db.put('blobs', { id: 'b2', text: 'y' });
  assert.deepEqual(await db.get('blobs', 'b2'), { id: 'b2', text: 'y' });
});

test('snapshots/idb: a transaction that fails without aborting still rejects', async () => {
  const { factory, state } = fakeIndexedDb({ failPuts: 1, failIn: 'blobs', failKind: 'error' });
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.put('blobs', { id: 'b1', text: 'x' }), /transaction failed/);
  assert.equal(state.errors, 1);
  assert.equal(state.aborts, 0, 'nothing aborted: the failure was reported on the transaction alone');
});

test('snapshots/idb: a read whose request fails rejects with the request\'s error', async () => {
  const { factory } = fakeIndexedDb({ failGets: 1 });
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.get('blobs', 'x'), /DataError/);
  // The adapter is still usable: one failed read is not a broken database.
  assert.equal(await db.get('blobs', 'x'), null);
});

test('snapshots/idb: a write that succeeds and is then aborted by its transaction rejects', async () => {
  // The case `req.onsuccess` cannot see: the request looked fine and the transaction gave up afterwards (a quota failure at
  // commit time). Resolving on the request would report a write the browser threw away.
  const { factory, state } = fakeIndexedDb({ abortAfterSuccess: 1 });
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.put('blobs', { id: 'b1', text: 'x' }), (e) => e && e.name === 'QuotaExceededError');
  assert.equal(state.aborts, 1);
  assert.equal(state.completes, 0, 'no transaction completed for that write');
  // And over the store: the capture is recorded as incomplete, never as complete.
  const second = fakeIndexedDb({ abortAfterSuccess: 1, failIn: 'blobs' });
  const db2 = await openSnapshotDb({ indexedDB: second.factory });
  const store = createSnapshotStore({ db: db2, now: (() => { let t = 1000; return () => (t += 1); })() });
  const out = await store.capture({ stepId: 'step-1', files: { 'app.js': 'v1' } });
  assert.equal(out.status, 'incomplete');
  assert.equal(out.entries[0].reason, 'quota');
});

test('snapshots/idb: with no argument the adapter uses the browser\'s own indexedDB', async () => {
  const { factory, data } = fakeIndexedDb();
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'indexedDB');
  const before = globalThis.indexedDB;
  try {
    globalThis.indexedDB = factory;
    const db = await openSnapshotDb();
    assert.ok(db, 'the global factory is the one that opened');
    await db.put('meta', { id: 'k', order: 1 });
    assert.deepEqual(await db.get('meta', 'k'), { id: 'k', order: 1 });
    assert.equal(data.get('meta').size, 1);
  } finally {
    if (had) globalThis.indexedDB = before; else delete globalThis.indexedDB;
  }
});

test('snapshots/idb: an open that hands back nothing is null, not a crash', async () => {
  for (const bad of [null, undefined, 42, 'db']) {
    const db = await openSnapshotDb({ indexedDB: { open: () => bad } });
    assert.equal(db, null, `open returned ${String(bad)}`);
  }
});

test('snapshots/idb: a request that fails rejects with its error', async () => {
  const { factory } = fakeIndexedDb();
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.get('not-a-store', 'x'), /NotFoundError/);
  await assert.rejects(() => db.put('not-a-store', { id: 'x' }), /NotFoundError/);
});

test('snapshots/idb: an open that errors, blocks or throws gives null instead of an exception', async () => {
  for (const openMode of ['error', 'blocked', 'throw']) {
    const { factory } = fakeIndexedDb({ openMode });
    const db = await openSnapshotDb({ indexedDB: factory });
    assert.equal(db, null, `openMode=${openMode}`);
  }
});

test('snapshots/idb: a browser with no usable IndexedDB gives null, and the page can still start', async () => {
  assert.equal(await openSnapshotDb({ indexedDB: null }), null);
  assert.equal(await openSnapshotDb({ indexedDB: {} }), null, 'an object without open() is not a factory');
  // And the fallback path: nothing on the global object either.
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'indexedDB');
  const before = globalThis.indexedDB;
  try {
    delete globalThis.indexedDB;
    assert.equal(await openSnapshotDb(), null);
  } finally {
    if (had) globalThis.indexedDB = before;
  }
});

test('snapshots/idb: over the real adapter, a refused write leaves the store an incomplete capture, not a throw', async () => {
  const { factory, data } = fakeIndexedDb({ failPuts: 1, failIn: 'blobs' });
  const db = await openSnapshotDb({ indexedDB: factory });
  const store = createSnapshotStore({ db, now: (() => { let t = 1000; return () => (t += 1); })() });
  const out = await store.capture({ stepId: 'step-1', files: { 'app.js': 'let a = 1;', 'b.js': 'let b = 2;' } });
  assert.equal(out.status, 'incomplete', 'the capture is recorded, and it says it is incomplete');
  const lost = out.entries.filter((e) => e.status === 'not-captured');
  // The refused write is the first path in order; everything after it is recorded as lost too, rather than written past a full
  // store and discovered at restore time.
  assert.deepEqual(lost.map((e) => e.path), ['app.js', 'b.js']);
  assert.ok(lost.every((e) => e.reason === 'quota'), lost.map((e) => e.reason).join(','));
  assert.ok(lost.every((e) => e.sha256 === null), 'no hash means no copy to restore from');
  assert.equal(data.get('blobs').size, 0, 'the browser stored nothing it refused');
  // The snapshot record itself was stored: the step is not lost, it is honestly incomplete.
  const held = await store.get('step-1');
  assert.ok(held, 'the snapshot record itself was stored');
  assert.equal(held.status, 'incomplete');
  // The step's own writes are recorded (as the page records them) so the restore's refusal is about the missing copy and not
  // about an unrecorded step.
  await store.recordStep({ stepId: 'step-1', written: [{ path: 'app.js', content: 'let a = 9;' }, { path: 'b.js', content: 'let b = 9;' }] });
  // And a restore of that step refuses the paths instead of restoring them from nothing.
  const files = { 'app.js': 'let a = 9;', 'b.js': 'let b = 9;' };
  const result = await store.restore({ stepId: 'step-1', scope: 'files', files });
  const why = result.refused.map((r) => `${r.path}:${r.why}`).sort();
  assert.deepEqual(why, ['app.js:not-captured', 'b.js:not-captured']);
  assert.deepEqual(files, { 'app.js': 'let a = 9;', 'b.js': 'let b = 9;' }, 'nothing was changed');
  assert.equal(data.get('blobs').has(sha256('let a = 1;')), false);
  assert.equal(data.get('blobs').has(sha256('let b = 2;')), false);
});

test('snapshots/idb seal: with no seal a write behaves as before and the seal never shows in meta', async () => {
  const { factory, data } = fakeIndexedDb();
  const db = await openSnapshotDb({ indexedDB: factory });
  assert.equal(await db.sealed(), false);
  await db.put('snapshots', { id: 's1', text: 'x' });
  assert.deepEqual(await db.get('snapshots', 's1'), { id: 's1', text: 'x' });
  await db.seal();
  assert.equal(await db.sealed(), true);
  assert.deepEqual(await db.all('meta'), [], 'the reserved record is not a meta record');
  assert.equal(await db.get('meta', '__fold_seal__'), null);
  assert.ok(data.get('meta').has('__fold_seal__'), 'it is really stored');
});

test('snapshots/idb seal: after the seal every write and delete is refused with code sealed and changes nothing; reads still work', async () => {
  const { factory, data } = fakeIndexedDb();
  const db = await openSnapshotDb({ indexedDB: factory });
  await db.put('snapshots', { id: 's1', text: 'x' });
  await db.seal();
  for (const store of STORE_NAMES) {
    await assert.rejects(() => db.put(store, { id: 'n', text: 'new' }), (e) => e.code === 'sealed', store);
  }
  await assert.rejects(() => db.del('snapshots', 's1'), (e) => e.code === 'sealed');
  assert.deepEqual(await db.get('snapshots', 's1'), { id: 's1', text: 'x' }, 'the record survived the refused delete');
  assert.equal(data.get('blobs').size, 0);
  assert.deepEqual(await db.all('snapshots'), [{ id: 's1', text: 'x' }]);
  await db.unseal();
  await db.put('snapshots', { id: 's2', text: 'y' });
  assert.equal((await db.all('snapshots')).length, 2, 'after the seal is cleared writes work again');
});

test('snapshots/idb seal: a second connection sees the seal the first wrote', async () => {
  const { factory } = fakeIndexedDb();
  const a = await openSnapshotDb({ indexedDB: factory });
  const b = await openSnapshotDb({ indexedDB: factory });
  await a.seal();
  await assert.rejects(() => b.put('journal', { id: 'j', text: 'late' }), (e) => e.code === 'sealed');
});

test('snapshots/idb seal: the reserved id cannot be written or deleted through the ordinary calls', async () => {
  const { factory } = fakeIndexedDb();
  const db = await openSnapshotDb({ indexedDB: factory });
  await assert.rejects(() => db.put('meta', { id: '__fold_seal__' }), (e) => e.code === 'reserved');
  await assert.rejects(() => db.del('meta', '__fold_seal__'), (e) => e.code === 'reserved');
  assert.equal(await db.sealed(), false);
});
