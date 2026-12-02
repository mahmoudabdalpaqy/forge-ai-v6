// tests/persistence/storage-quota.test.js
// The chunked write against a store that behaves like the one the layer talks to.
//
// The fake fires EXACTLY what packages/persistence/index.js listens for and nothing else: a request with onsuccess/onerror,
// and a transaction with oncomplete/onabort/onerror and .error. The first two attempts at this fake hung because it returned a
// wrapper object from db.transaction() while its timer fired on a different object, so the layer set handlers nothing ever
// called - the fake was wrong, not the layer. That divergence is written down here because it cost two attempts and it is the
// only place this fake is allowed to differ from a browser.
//
// Divergences that remain, all deliberate: one store, no key generators, no version upgrades after open, byte accounting by
// byteLength, and a write that would exceed the budget refuses the whole transaction with QuotaExceededError (the browser may
// instead fail the request). Those do not change what is being proven here: which chunks get written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeImage, readImage, probeStorage, writeFailure } from '../../packages/persistence/index.js';

function makeIdb({ maxBytes = Infinity } = {}) {
  const data = new Map();
  let budget = maxBytes;
  let puts = 0;
  let failManifest = false;
  // A missing entry costs nothing: the first version returned 8 for undefined, so a new key looked like a no-op and the
  // quota test passed on a store that never refused. That is the same class as a green test on a fake that cannot fail.
  const bytes = (v) => (v === undefined || v === null ? 0 : v.byteLength !== undefined ? v.byteLength : 8);
  const total = () => [...data.values()].reduce((n, v) => n + bytes(v), 0);

  function transaction(storeName, mode) {
    const ops = [];
    const t = { mode, error: null, oncomplete: null, onabort: null, onerror: null };
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        let failure = null;
        for (const op of ops.splice(0)) {
          try { failure = op.apply() || null; } catch (e) { failure = e; if (op.request && op.request.onerror) op.request.onerror(); }
          if (failure) break;
        }
        if (failure) { t.error = failure; if (t.onerror) t.onerror(); if (t.onabort) t.onabort(); }
        else if (t.oncomplete) t.oncomplete();
      });
    };
    const store = {
      put(value, key) {
        const req = { result: undefined, onsuccess: null, onerror: null };
        ops.push({ request: req, apply: () => {
          puts += 1;
          const add = bytes(value) - bytes(data.get(key));
          if (total() + add > budget) throw new DOMException('quota exceeded in the fake store', 'QuotaExceededError');
          data.set(key, value);
          if (req.onsuccess) req.onsuccess();
          return null;
        } });
        schedule();
        return req;
      },
      get(key) {
        const req = { result: undefined, onsuccess: null, onerror: null };
        ops.push({ request: req, apply: () => {
          if (failManifest && String(key).endsWith(':manifest')) throw new DOMException('manifest unreadable in the fake', 'NotReadableError');
          req.result = data.get(key); if (req.onsuccess) req.onsuccess(); return null;
        } });
        schedule();
        return req;
      },
      getAllKeys() {
        const req = { result: undefined, onsuccess: null, onerror: null };
        ops.push({ request: req, apply: () => { req.result = [...data.keys()]; if (req.onsuccess) req.onsuccess(); return null; } });
        schedule();
        return req;
      },
      delete(key) {
        const req = { result: undefined, onsuccess: null, onerror: null };
        ops.push({ request: req, apply: () => { data.delete(key); if (req.onsuccess) req.onsuccess(); return null; } });
        schedule();
        return req;
      },
      getKey(key) {
        const req = { result: undefined, onsuccess: null, onerror: null };
        ops.push({ request: req, apply: () => { req.result = data.has(key) ? key : undefined; if (req.onsuccess) req.onsuccess(); return null; } });
        schedule();
        return req;
      },
    };
    t.objectStore = () => store;
    return t;
  }

  const db = { objectStoreNames: { contains: () => true }, transaction, close() {} };
  const indexedDB = {
    open() {
      const req = { result: db, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
      return req;
    },
  };
  return { indexedDB, data, puts: () => puts, setBudget: (b) => { budget = b; }, failManifestReads: (v) => { failManifest = v; } };
}

const install = (fake) => { globalThis.indexedDB = fake.indexedDB; };

test('an image round-trips through chunks, and a second write of the same bytes writes nothing', async () => {
  const fake = makeIdb();
  install(fake);
  const image = new Uint8Array(2 * 1024 * 1024 + 123);
  for (let i = 0; i < image.length; i += 1) image[i] = i % 251;

  const first = await writeImage('forge', image);
  assert.equal(first.chunks, 3, 'a 2 MB + 123 B image is three chunks');
  assert.equal(first.written, 3);
  assert.equal(fake.puts(), 4, 'three chunk puts plus the manifest pointer, and nothing else');

  const back = await readImage('forge');
  assert.equal(back.length, image.length);
  assert.deepEqual(Buffer.from(back), Buffer.from(image));

  const before = fake.puts();
  const second = await writeImage('forge', image);
  assert.equal(second.chunks, 3);
  assert.equal(second.written, 0, 'every chunk is already stored, so unchanged bytes write nothing');
  assert.equal(fake.puts() - before, 2, 'a no-change flush writes the pointer and the previous manifest, and no chunks');
});

test('only the changed chunk is written when one chunk of the image changes', async () => {
  const fake = makeIdb();
  install(fake);
  const image = new Uint8Array(3 * 1024 * 1024);
  image.fill(7);
  await writeImage('forge', image);
  const changed = Uint8Array.from(image);
  changed[2 * 1024 * 1024 + 5] = 9;
  const before = fake.puts();
  const again = await writeImage('forge', changed);
  assert.equal(again.chunks, 3);
  assert.equal(again.written, 1, 'the third chunk changed and the first two did not');
  assert.equal(fake.puts() - before, 3, 'one chunk put, the pointer, and the previous manifest');
});

test('a genuine QuotaExceededError from the store is named storage-too-small', async () => {
  const fake = makeIdb({ maxBytes: 1024 * 1024 + 512 * 1024 });
  install(fake);
  // Varying bytes on purpose: an all-zero image dedupes to one chunk and never reaches the budget, which is how this test
  // passed while proving nothing the first time it was written.
  const image = new Uint8Array(3 * 1024 * 1024);
  for (let i = 0; i < image.length; i += 1) image[i] = i % 251;
  await assert.rejects(() => writeImage('forge', image), (err) => {
    assert.equal(err.code, 'storage-too-small', `expected storage-too-small, got ${err.code}: ${err.message}`);
    assert.match(err.message, /storage is full or too small/);
    return true;
  });
});

test('the open-time probe reports too-small under a full budget and ok otherwise', async () => {
  install(makeIdb({ maxBytes: 0 }));
  assert.equal(await probeStorage(), 'too-small');
  install(makeIdb({ maxBytes: 1024 }));
  assert.equal(await probeStorage(), 'ok');
});

test('compaction deletes only chunks no live or previous manifest names, and only after the flip', async () => {
  const fake = makeIdb();
  install(fake);
  const big = new Uint8Array(3 * 1024 * 1024);
  for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
  const first = await writeImage('forge', big);
  assert.equal(first.chunks, 3);
  assert.equal(first.swept, 0, 'the first write has nothing to sweep');

  const small = new Uint8Array(1024 * 1024);
  for (let i = 0; i < small.length; i += 1) small[i] = i % 251;
  const second = await writeImage('forge', small);
  // The previous manifest still names the three chunks, so a read that started before this flip can finish.
  assert.equal(second.swept, 0, 'nothing is swept while the previous manifest still names it');

  const third = await writeImage('forge', small);
  assert.equal(third.swept, 2, 'the two chunks only the older generation named are now unreachable and go');

  const chunkKeys = [...fake.data.keys()].filter((k) => String(k).startsWith('chunk:'));
  assert.equal(chunkKeys.length, 1, 'one chunk remains, the one the image actually needs');
  const back = await readImage('forge');
  assert.deepEqual(Buffer.from(back), Buffer.from(small), 'and the image still reads back exactly');
});

test('compacting one image does not touch a chunk another image still names', async () => {
  const fake = makeIdb();
  install(fake);
  const a = new Uint8Array(1024 * 1024); for (let i = 0; i < a.length; i += 1) a[i] = i % 251;
  const b = new Uint8Array(1024 * 1024); for (let i = 0; i < b.length; i += 1) b[i] = (i * 7) % 251;
  await writeImage('one', a);
  await writeImage('two', b);
  // Rewriting 'two' with something else must not delete the chunk 'one' still names.
  await writeImage('two', a);
  await writeImage('two', a);
  assert.deepEqual(Buffer.from(await readImage('one')), Buffer.from(a), 'the first image still reads back');
  assert.deepEqual(Buffer.from(await readImage('two')), Buffer.from(a));
});

test('a sweep that cannot read a manifest deletes nothing, because an unreadable manifest names nothing', async () => {
  // This is the bug the 24 MiB gate found: a manifest read that failed was treated as "this manifest names no chunks", so every
  // chunk looked unreachable and the sweep deleted the live image. A skipped sweep is a leak; a wrong sweep is lost work.
  const fake = makeIdb();
  install(fake);
  const image = new Uint8Array(2 * 1024 * 1024); for (let i = 0; i < image.length; i += 1) image[i] = i % 251;
  await writeImage('forge', image);
  const chunksBefore = [...fake.data.keys()].filter((k) => String(k).startsWith('chunk:')).length;
  fake.failManifestReads(true);
  const second = await writeImage('forge', image);
  assert.equal(second.swept, 0, 'nothing is swept when a manifest cannot be read');
  const chunksAfter = [...fake.data.keys()].filter((k) => String(k).startsWith('chunk:')).length;
  assert.equal(chunksAfter, chunksBefore, 'and no chunk was deleted');
  fake.failManifestReads(false);
  assert.deepEqual(Buffer.from(await readImage('forge')), Buffer.from(image), 'the image still reads back');
});

test('an absent manifest names nothing and the sweep continues, unlike an unreadable one', async () => {
  // The two must not collapse: real IndexedDB returns undefined for a missing key, which is "no manifest here", while a read that
  // throws is "cannot tell". The first lets the sweep run; the second must stop it. This pins the difference.
  const fake = makeIdb();
  install(fake);
  const image = new Uint8Array(2 * 1024 * 1024); for (let i = 0; i < image.length; i += 1) image[i] = i % 251;
  await writeImage('forge', image);
  // A chunk nothing names, plus a manifest key that does not exist: the orphan is swept, the image survives.
  fake.data.set('chunk:0000000000000000', new Uint8Array(16));
  fake.data.delete('forge:manifest.prev');
  const again = await writeImage('forge', image);
  assert.equal(again.swept, 1, 'the orphan goes and the absent manifest does not stop the sweep');
  assert.deepEqual(Buffer.from(await readImage('forge')), Buffer.from(image));
});

test('a torn image refuses instead of returning half of one', async () => {
  const fake = makeIdb();
  install(fake);
  const image = new Uint8Array(2 * 1024 * 1024);
  image.fill(3);
  await writeImage('forge', image);
  for (const key of [...fake.data.keys()]) if (String(key).startsWith('chunk:')) { fake.data.delete(key); break; }
  await assert.rejects(() => readImage('forge'), (err) => {
    assert.equal(err.code, 'image-torn');
    return true;
  });
});

test('a genuine QuotaExceededError and any other write error keep different names', () => {
  assert.equal(writeFailure('chunk abc', { error: new DOMException('the quota has been exceeded', 'QuotaExceededError') }).code, 'storage-too-small');
  assert.equal(writeFailure('the manifest', { error: new DOMException('aborted', 'AbortError') }).code, 'image-write-failed');
  assert.equal(writeFailure('chunk x', {}).code, 'image-write-failed');
});
