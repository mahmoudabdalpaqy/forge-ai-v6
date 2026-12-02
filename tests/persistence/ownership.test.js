// tests/persistence/ownership.test.js
// P8 slice 3's first gate (ADR-P8-03, docs/P8_DESIGN.md §4.3): the STATE_KEY -> storage keys table, and the per-key write gate.
//
// The two tests that make `not-state` something other than a label anyone can write:
//   - a write by a module that does not own the key is refused, with the key named, and the owner's write of the same key lands;
//   - a key with neither an owner nor a not-state row is refused rather than defaulted open.
// Plus the two coverage tests: every declared state key is accounted for, and every carried key in docs/P8_V5_KEYS.md is either
// mapped to a state key or declared not-state with a reason - so a key added to the document cannot quietly go unmigrated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STATE_KEYS, V5_STATE_OWNERS } from '../../packages/core/state-ownership.js';
import {
  STATE_KEY_STORAGE, STORAGE_KEY_TO_STATE, NOT_STATE, PREFIX_STATE, describeStorageKey, assertStorageWrite,
} from '../../packages/persistence/ownership.js';

const ROOT = new URL('../../', import.meta.url);

test('every declared state key maps to at least one storage key, or is recorded as having none', () => {
  assert.equal(STATE_KEYS.length, 12, 'the twelve declared state keys');
  for (const key of STATE_KEYS) {
    assert.ok(Object.prototype.hasOwnProperty.call(STATE_KEY_STORAGE, key), `state key "${key}" is missing from STATE_KEY_STORAGE: add its storage keys, or an empty list if it lives only in memory`);
    assert.ok(Array.isArray(STATE_KEY_STORAGE[key]), `state key "${key}" must map to a list`);
  }
  for (const key of Object.keys(STATE_KEY_STORAGE)) {
    assert.ok(STATE_KEYS.includes(key), `STATE_KEY_STORAGE has "${key}", which is not a declared state key`);
  }
  // The honest empty answers, named so they cannot be mistaken for omissions.
  assert.deepEqual(STATE_KEY_STORAGE.heldPatch, [], 'heldPatch is memory only');
  assert.deepEqual(STATE_KEY_STORAGE.ui, [], 'ui is session state, memory only');
});

test('every migrated storage key maps to exactly one state key, or is declared not-state with a reason', () => {
  for (const [storageKey, stateKey] of Object.entries(STORAGE_KEY_TO_STATE)) {
    assert.ok(STATE_KEYS.includes(stateKey), `${storageKey} maps to "${stateKey}", which is not a declared state key`);
    assert.ok(!Object.prototype.hasOwnProperty.call(NOT_STATE, storageKey), `${storageKey} is both mapped and declared not-state`);
  }
  for (const [storageKey, reason] of Object.entries(NOT_STATE)) {
    assert.ok(typeof reason === 'string' && reason.length > 20, `not-state row for ${storageKey} needs a reason, not a label`);
    assert.ok(!Object.prototype.hasOwnProperty.call(STORAGE_KEY_TO_STATE, storageKey), `${storageKey} is declared not-state and mapped`);
  }
  for (const prefix of Object.keys(PREFIX_STATE)) {
    assert.ok(!Object.prototype.hasOwnProperty.call(STORAGE_KEY_TO_STATE, prefix), `prefix ${prefix} must not also be an exact key`);
  }
});

test('every carried key in docs/P8_V5_KEYS.md is mapped to a state key or declared not-state', () => {
  // The document is the measurement; this test is what stops the two drifting. A carried row that is in neither table is a key the
  // import would silently leave behind, which is the failure this table exists to prevent.
  const doc = readFileSync(new URL('docs/P8_V5_KEYS.md', ROOT), 'utf8');
  const carried = [];
  for (const line of doc.split('\n')) {
    if (!line.startsWith('| `forge.')) continue;
    const cells = line.split('|').map((c) => c.trim());
    const key = (cells[1] || '').replace(/`/g, '');
    const decision = cells[4] || '';
    if (/^carried/.test(decision)) carried.push(key);
  }
  assert.ok(carried.length >= 15, `the document lists carried keys (found ${carried.length})`);
  const unmapped = carried.filter((key) => {
    if (Object.prototype.hasOwnProperty.call(STORAGE_KEY_TO_STATE, key)) return false;
    if (Object.prototype.hasOwnProperty.call(NOT_STATE, key)) return false;
    return !Object.keys(PREFIX_STATE).some((prefix) => key.startsWith(prefix));
  });
  assert.deepEqual(unmapped, [], `carried keys with no row here: ${unmapped.join(', ')}`);
});

test('a write by a module that does not own the key is refused with the key named, and the owner can write it', () => {
  // forge.cfg belongs to the settings owner; the files/editor module has no business writing it.
  assert.throws(() => assertStorageWrite({ storageKey: 'forge.cfg', writer: 'editor' }), (err) => {
    assert.equal(err.code, 'E_POLICY_DENIED');
    assert.equal(err.storageKey, 'forge.cfg');
    assert.match(err.message, /forge\.cfg/);
    assert.match(err.message, /settings/, 'the refusal says who does own it');
    return true;
  });
  assert.deepEqual(assertStorageWrite({ storageKey: 'forge.cfg', writer: 'settings' }), { stateKey: 'cfg', owner: 'settings' });
});

test('the declared extra writers of a key are allowed, and nobody else is', () => {
  // forge.files is owned by editor, with patches and brain declared as writers (the app's own table).
  assert.equal(assertStorageWrite({ storageKey: 'forge.files', writer: 'editor' }).stateKey, 'files');
  assert.equal(assertStorageWrite({ storageKey: 'forge.files', writer: 'brain' }).stateKey, 'files');
  assert.throws(() => assertStorageWrite({ storageKey: 'forge.files', writer: 'queue' }), /may not write storage key "forge\.files"/);
});

test('a key with neither an owner nor a not-state row is refused, not defaulted open', () => {
  assert.throws(() => assertStorageWrite({ storageKey: 'forge.nobody.declared.this', writer: 'editor' }), (err) => {
    assert.equal(err.code, 'E_UNOWNED_KEY');
    assert.equal(err.storageKey, 'forge.nobody.declared.this');
    assert.match(err.message, /unowned key/);
    return true;
  });
});

test('a not-state key is writable only by the modules the caller names for it', () => {
  assert.throws(() => assertStorageWrite({ storageKey: 'forge.brains.registry', writer: 'editor' }), (err) => {
    assert.equal(err.code, 'E_POLICY_DENIED');
    assert.match(err.message, /not-state/);
    return true;
  });
  assert.deepEqual(assertStorageWrite({ storageKey: 'forge.brains.registry', writer: 'brain-registry', notStateWriters: ['brain-registry'] }), { stateKey: null, owner: null });
});

test('the prefix family resolves to its state key', () => {
  assert.equal(describeStorageKey('forge.brain.mem.brain-17').stateKey, 'mem');
  assert.deepEqual(STATE_KEY_STORAGE.mem, ['forge.mem'], 'the family is declared once, as a prefix, not also as an exact key');
  assert.equal(describeStorageKey('forge.brain.mem.brain-17').owner, 'memory');
});

test('the ownership table in the loader is the same table as the package', () => {
  // The loader is a classic script and cannot import the package, so the rows exist twice. This is the check that keeps them one
  // table: parse the loader's literal and compare. A key owned in one place and unowned in the other is how a gate becomes a label.
  const loader = readFileSync(new URL('core/forge-v6-loader.js', ROOT), 'utf8');
  const ownersBlock = loader.slice(loader.indexOf('var owners = {'), loader.indexOf('};', loader.indexOf('var owners = {')));
  const rows = {};
  for (const m of ownersBlock.matchAll(/(\w+):\s*\[([^\]]*)\]/g)) rows[m[1]] = m[2].split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
  const pkg = Object.fromEntries(Object.entries(V5_STATE_OWNERS).map(([k, v]) => [k, [...v]]));
  assert.deepEqual(rows, pkg, 'core/forge-v6-loader.js and packages/core/state-ownership.js must carry the same owner rows');
});
