// tests/persistence/key-store.test.js
// The destination, judged by what it does when it is not there. A private window, a browser with no IndexedDB and a store that
// fails to open all have to produce the same thing: a store that says it is unavailable and never pretends to have written, so the
// caller can fall back to the raw side and the project still renders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openKeyStore, memoryKeyStore, KeyStoreError } from '../../packages/persistence/key-store.js';

test('the memory store holds what is written and drops what is removed', async () => {
  const store = memoryKeyStore();
  assert.equal(store.available, true);
  assert.equal(await store.get('forge.cfg'), null);
  await store.set('forge.cfg', '{"theme":"dark"}');
  assert.equal(await store.get('forge.cfg'), '{"theme":"dark"}');
  assert.deepEqual(await store.keys(), ['forge.cfg']);
  await store.remove('forge.cfg');
  assert.equal(await store.get('forge.cfg'), null);
});

test('no IndexedDB in the browser means an unavailable store, not a throw', async () => {
  const store = await openKeyStore({ indexedDB: null });
  assert.equal(store.available, false);
  assert.equal(store.reason, 'no-indexeddb');
  await assert.rejects(() => store.set('forge.cfg', 'x'), (err) => err instanceof KeyStoreError && err.reason === 'no-indexeddb');
  await assert.rejects(() => store.get('forge.cfg'), (err) => err instanceof KeyStoreError && err.reason === 'no-indexeddb');
  await assert.rejects(() => store.keys(), (err) => err instanceof KeyStoreError && err.reason === 'no-indexeddb');
});

test('a store that fails to open is unavailable, and says so rather than throwing', async () => {
  const fakeIdb = {
    open: () => {
      const request = { result: null, error: new Error('blocked'), onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => { if (request.onerror) request.onerror(); });
      return request;
    },
  };
  const store = await openKeyStore({ indexedDB: fakeIdb });
  assert.equal(store.available, false);
  assert.equal(store.reason, 'open-failed');
  await assert.rejects(() => store.set('forge.cfg', 'x'), (err) => err instanceof KeyStoreError && err.reason === 'open-failed');
});

test('a store that opens without the object store is reported as such, and is closed again', async () => {
  let closed = false;
  const fakeDb = { objectStoreNames: { contains: () => false }, close: () => { closed = true; } };
  const fakeIdb = {
    open: () => {
      const request = { result: fakeDb, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => { if (request.onsuccess) request.onsuccess(); });
      return request;
    },
  };
  const store = await openKeyStore({ indexedDB: fakeIdb });
  assert.equal(store.available, false);
  assert.equal(store.reason, 'no-store');
  assert.equal(closed, true, 'a database that cannot hold a key is not left open');
});

test('setMany lands every key together, and the unavailable store refuses it', async () => {
  const store = memoryKeyStore();
  await store.setMany({ a: '1', b: '2' });
  assert.equal(await store.get('a'), '1');
  assert.equal(await store.get('b'), '2');
  const gone = await openKeyStore({ indexedDB: null });
  await assert.rejects(() => gone.setMany({ a: '1' }));
});

test('apply sets and removes in one step; a failed apply writes nothing; the unavailable store refuses it', async () => {
  const store = memoryKeyStore({ a: '1', b: '2' });
  await store.apply({ set: { c: '3', a: '9' }, remove: ['b'] });
  assert.deepEqual((await store.keys()).sort(), ['a', 'c']);
  assert.equal(await store.get('a'), '9');
  store.failApply(1);
  await assert.rejects(() => store.apply({ set: { d: '4' }, remove: ['a'] }), (e) => e.name === 'KeyStoreError');
  assert.deepEqual((await store.keys()).sort(), ['a', 'c'], 'nothing landed');
  await store.apply({ set: { d: '4' } });
  assert.equal(await store.get('d'), '4', 'the next apply works');
  const gone = await openKeyStore({ indexedDB: null });
  await assert.rejects(() => gone.apply({ set: { x: '1' } }), (e) => e.name === 'KeyStoreError');
});

// A listing that could not be read must be an error. Two failure shapes of the real store: a transaction that cannot start, and a
// request that errors. Both used to answer an empty list.
function dbWith(behaviour) {
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    close: () => {},
    transaction: () => {
      if (behaviour === 'no-tx') throw new Error('InvalidStateError');
      return { objectStore: () => ({ getAllKeys: () => { const r = { result: null, error: new Error('read'), onsuccess: null, onerror: null }; queueMicrotask(() => { if (behaviour === 'error') r.onerror(); else { r.result = ['a', 'b']; r.onsuccess(); } }); return r; } }) };
    },
  };
  return { open: () => { const request = { result: fakeDb, error: null, onsuccess: null, onerror: null, onupgradeneeded: null }; queueMicrotask(() => request.onsuccess()); return request; } };
}
test('keys() throws when its transaction cannot start or its request errors, and answers the keys when it can read', async () => {
  await assert.rejects(async () => (await openKeyStore({ indexedDB: dbWith('no-tx') })).keys(), (e) => e instanceof KeyStoreError && e.reason === 'read-failed');
  await assert.rejects(async () => (await openKeyStore({ indexedDB: dbWith('error') })).keys(), (e) => e instanceof KeyStoreError && e.reason === 'read-failed');
  assert.deepEqual(await (await openKeyStore({ indexedDB: dbWith('ok') })).keys(), ['a', 'b']);
  const mem = memoryKeyStore({ a: '1' });
  mem.failKeys(1);
  await assert.rejects(() => mem.keys(), (e) => e.reason === 'read-failed');
  assert.deepEqual(await mem.keys(), ['a'], 'one armed failure, then it reads again');
});

test('an armed failApply that nothing consumed is cleared by disarm(), so it cannot reach an unrelated later call', async () => {
  const store = memoryKeyStore();
  store.failApply(2);
  assert.equal(store.armed(), 2);
  store.disarm();
  assert.equal(store.armed(), 0);
  await store.apply({ set: { a: '1' } });
  assert.equal(await store.get('a'), '1');
});
