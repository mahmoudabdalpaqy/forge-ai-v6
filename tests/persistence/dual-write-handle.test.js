// D3, step 2 of the forge.mem move: the dual writer has to be reachable from the page, and the page loads packages as classic
// bundles, not ES modules. This checks the writer survives that trip: the persistence bundle carries it, and a writer made from
// the bundle's own export puts a value on both sides. The page handle itself (Forge.persistence.dualWrite) is the next step and
// is not asserted here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const BUNDLE = fs.readFileSync(new URL('../../core/forge-v6-persistence.bundle.js', import.meta.url), 'utf8');

function loadBundle() {
  const root = { console, setTimeout, clearTimeout, Promise, TextEncoder, TextDecoder, crypto: globalThis.crypto };
  root.globalThis = root;
  root.window = root;
  vm.createContext(root);
  vm.runInContext(BUNDLE, root, { filename: 'core/forge-v6-persistence.bundle.js' });
  return root;
}

const storageOf = () => {
  const map = new Map();
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: (k) => { map.delete(k); } };
};

test('the persistence bundle carries the dual writer', () => {
  const root = loadBundle();
  const P = root.ForgeV6Persistence;
  assert.ok(P, 'the bundle installs its global');
  assert.equal(typeof P.createDualWriter, 'function', 'createDualWriter is exported, so the page can reach it without a module loader');
});

test('a writer made from the bundle puts forge.mem on both sides, and a failed store write still leaves the raw value', () => {
  const root = loadBundle();
  const raw = storageOf();
  const store = storageOf();
  const writer = root.ForgeV6Persistence.createDualWriter({ raw, store });
  assert.equal(JSON.stringify(writer.write('forge.mem', 'remember this')), JSON.stringify({ key: 'forge.mem', ok: true, raw: true, store: true }));
  assert.equal(raw.getItem('forge.mem'), 'remember this', 'the raw key, which is the one the existing readers read');
  assert.equal(store.getItem('forge.mem'), 'remember this', 'the store, kept in step');

  const failing = { getItem: () => null, setItem: () => { throw new Error('store is full'); }, removeItem: () => {} };
  const w2 = root.ForgeV6Persistence.createDualWriter({ raw, store: failing });
  const r = w2.write('forge.mem', 'still here');
  assert.equal(r.ok, false, 'the partial result says so');
  assert.equal(r.raw, true, 'the raw write happened first, so the V5 readers see the value');
  assert.equal(raw.getItem('forge.mem'), 'still here');
});

test('a value only the store holds is returned on read, and a raw value repairs the store', () => {
  const root = loadBundle();
  const raw = storageOf();
  const store = storageOf();
  const writer = root.ForgeV6Persistence.createDualWriter({ raw, store });
  store.setItem('forge.mem', 'store only');
  assert.equal(writer.read('forge.mem'), 'store only', 'the store value is returned when raw has none');
  raw.setItem('forge.mem', 'raw wins');
  assert.equal(writer.read('forge.mem'), 'raw wins', 'raw is authoritative, as the module header says');
  assert.equal(store.getItem('forge.mem'), 'raw wins', 'and the store is repaired from it');
});
