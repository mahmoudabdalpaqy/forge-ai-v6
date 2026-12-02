// tests/persistence/import-gate.test.js
// The gate's job is to say which state a store is in, so the app can say it. These are the states, one test each, because a state
// with no name is a state nobody surfaces - which is how a half-copied project stayed invisible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport } from '../../packages/persistence/import-v5.js';
import { applyImport, STAGING_PREFIX, COMMIT_KEY } from '../../packages/persistence/import-apply.js';
import { openImportGate } from '../../packages/persistence/import-gate.js';

function storageOf(entries = {}) {
  const map = new Map(Object.entries(entries));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: (k) => { map.delete(k); }, keys: () => [...map.keys()], get length() { return map.size; }, key: (i) => [...map.keys()][i] ?? null };
}

test('a store with nothing to recover is clean, and the app may read it', () => {
  const gate = openImportGate(storageOf({ 'forge.cfg': '{}' }));
  assert.equal(gate.ok, true);
  assert.equal(gate.kind, 'clean');
  assert.equal(gate.blocked, false);
});

test('a commit record whose staged copy is damaged is a named blocked state, not a silent repeat', () => {
  const target = storageOf();
  const plan = planImport({ storage: storageOf({ 'forge.cfg': JSON.stringify({ theme: 'dark' }), 'forge.files': '{}' }), now: 1000 });
  applyImport({ plan, target, now: 2000, id: 'imp-g' });
  // Put the store back into the mid-copy state with the commit record intact and one envelope gone.
  for (const entry of plan.carried) target.setItem(entry.key, JSON.stringify(entry.value));
  target.setItem(COMMIT_KEY, JSON.stringify({ id: 'imp-g', at: 2000, entries: [{ key: 'forge.cfg', stageKey: STAGING_PREFIX + 'imp-g.forge.cfg', checksum: 'deadbeefdeadbeef' }] }));
  target.setItem(STAGING_PREFIX + 'imp-g.forge.cfg', 'torn');
  const gate = openImportGate(target);
  assert.equal(gate.blocked, true);
  assert.equal(gate.kind, 'blocked-staged', 'the user is told the transfer stopped part way');
  assert.equal(gate.ok, false);
});

test('a gate that throws is a named blocked state rather than a pass', () => {
  const hostile = { getItem: () => { throw new Error('storage refused to answer'); }, setItem: () => {}, removeItem: () => {}, length: 0, key: () => null };
  const gate = openImportGate(hostile);
  assert.equal(gate.blocked, true);
  assert.equal(gate.kind, 'gate-failed');
  assert.match(gate.state.error, /storage refused to answer/);
});

test('a store with no storage at all is refused, not defaulted open', () => {
  const gate = openImportGate(null);
  assert.equal(gate.ok, false);
  assert.equal(gate.kind, 'gate-failed');
});
