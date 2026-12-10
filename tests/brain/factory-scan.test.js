// brain/factory-scan.js is the two pure scans the Dynamic Brain Factory runs over anything it did not author.
// They were lifted out of brain/brain-factory.js, and the point of this file is that the lift changed nothing:
// the module is compared against the code it replaced, which is kept verbatim in fixtures/factory-scan-before.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { install as installBefore } from './fixtures/factory-scan-before.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** Loads a brain script the way the page does: an IIFE over a Forge object with the pieces it expects. */
function load(file) {
  const Forge = { security: { UNSAFE_KEYS: new Set(['__proto__', 'constructor', 'prototype']) }, brain: {}, modules: { register: () => {} } };
  const ctx = vm.createContext({ Forge, Set, Object, Array, String, JSON, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), ctx, { filename: file });
  return Forge;
}

const after = load('brain/factory-scan.js').brain.factoryScan;
const before = (() => {
  const Forge = { security: { UNSAFE_KEYS: new Set(['__proto__', 'constructor', 'prototype']) } };
  installBefore(Forge);
  return Forge.beforeScan;
})();

/** Values from the vm realm carry that realm's prototypes, so compare plain JSON copies. */
const norm = v => JSON.parse(JSON.stringify(v));

const KEYED = (k) => { const o = {}; o[k] = 1; return o; };
const CORPUS = [
  ['clean object', { name: 'x', version: '1.0.0' }],
  ['nested clean', { a: { b: { c: [1, 2, 3] } } }],
  ['function value', { name: 'x', run: function () { return 1; } }],
  ['nested function', { a: [{ b: () => 1 }] }],
  ['__proto__ own key', Object.defineProperty({}, '__proto__', { value: {}, enumerable: true, configurable: true })],
  ['constructor key', KEYED('constructor')],
  ['prototype key', KEYED('prototype')],
  ['eval key', { spec: { eval: 'x' } }],
  ['handler key deep', { a: { b: [{ handler: 1 }] } }],
  ['every forbidden key', Object.fromEntries([...after.FORBIDDEN_FACTORY_KEYS].map(k => [k, true]))],
  ['array root', [{ eval: 1 }, { ok: true }]],
  ['null and primitives', { a: null, b: 0, c: '', d: false }],
];

test('the lifted scans return exactly what the inline originals returned', () => {
  for (const [label, value] of CORPUS) {
    assert.deepEqual(norm(after.scanForbiddenKeys(value)), norm(before.scanForbiddenKeys(value)), `scanForbiddenKeys differs on: ${label}`);
  }
  const RAW = ['', '{}', '{"a":1}', '{"__proto__":{}}', '{"constructor": 1}', '{"prototype":1}', 'not json at all', null, undefined, '"__PROTO__": 2'];
  for (const raw of RAW) {
    assert.deepEqual(norm(after.scanRawJsonForUnsafeKeys(raw)), norm(before.scanRawJsonForUnsafeKeys(raw)), `scanRawJsonForUnsafeKeys differs on: ${String(raw)}`);
  }
  assert.deepEqual([...after.FORBIDDEN_FACTORY_KEYS].sort(), [...before.FORBIDDEN_FACTORY_KEYS].sort(), 'the forbidden key set must be the same set');
});

test('the scans still reject what they were written to reject', () => {
  assert.deepEqual(norm(after.scanForbiddenKeys({ run: function () {} })), [
    { field: 'root.run', code: 'EXECUTABLE_CODE_FORBIDDEN', message: 'Executable functions are strictly forbidden.' },
  ]);
  assert.deepEqual(norm(after.scanForbiddenKeys({ a: { b: [{ handler: 1 }] } })), [
    { field: 'root.a.b[0].handler', code: 'FORBIDDEN_EXECUTABLE_OR_BYPASS_KEY', message: 'Forbidden key "handler" rejected by security policy.' },
  ]);
  assert.equal(after.FORBIDDEN_FACTORY_KEYS.size, 17, 'the 17 forbidden keys are pinned; a removal here is a security change, not a refactor');
  for (const key of ['eval', 'autoGrant', 'bypassPermissions', 'allowSecretsAccess']) {
    assert.equal(after.scanForbiddenKeys(KEYED(key))[0].code, 'FORBIDDEN_EXECUTABLE_OR_BYPASS_KEY', `${key} must be refused`);
  }
  assert.deepEqual(norm(after.scanRawJsonForUnsafeKeys('{"__proto__": {}}')), {
    ok: false, key: '__proto__', message: 'Raw JSON contains forbidden prototype pollution key "__proto__".',
  });
  assert.deepEqual(norm(after.scanRawJsonForUnsafeKeys('{"name": "x"}')), { ok: true });
});

test('the module is registered and reachable where the factory expects it', () => {
  const registered = [];
  const Forge = { security: { UNSAFE_KEYS: new Set() }, brain: {}, modules: { register: (id, meta) => registered.push([id, meta]) } };
  const ctx = vm.createContext({ Forge, Set, Object, Array, String, JSON, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'brain/factory-scan.js'), 'utf8'), ctx, { filename: 'brain/factory-scan.js' });
  assert.equal(registered.length, 1);
  assert.equal(registered[0][0], 'brain/factory-scan');
  assert.equal(registered[0][1].layer, 'brain');
  assert.deepEqual(norm(registered[0][1].exports), ['Forge.brain.factoryScan']);
});
