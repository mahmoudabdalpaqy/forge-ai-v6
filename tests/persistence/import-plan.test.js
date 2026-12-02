// tests/persistence/import-plan.test.js
// The V5 import's plan, measured against a storage rather than guessed: what is carried, what is refused and why, what is never
// migrated, what is simply not there, and the per-file rows for forge.files.
//
// This is the half that can be compared field by field with a run, which is the design's requirement for the scratch preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, checksumOf, CARRIED_KEYS, NEVER_MIGRATE, MAX_VALUE_BYTES } from '../../packages/persistence/import-v5.js';

// A storage shaped like the one the page has: getItem by name, and the length/key pair that lets a prefix family be walked. A
// storage without the pair is a separate case below, because claiming a family is absent when it cannot be walked is the fault
// this file exists to pin.
function storageOf(entries) {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    keys: () => [...map.keys()],
  };
}

function blindStorageOf(entries) {
  const map = new Map(Object.entries(entries));
  return { getItem: (key) => (map.has(key) ? map.get(key) : null) };
}

test('a value that is there is carried with its state key and a checksum of what was read', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': JSON.stringify({ provider: 'local', theme: 'dark' }) }), now: 1000 });
  const cfg = plan.carried.find((c) => c.key === 'forge.cfg');
  assert.ok(cfg, 'forge.cfg is carried');
  assert.equal(cfg.stateKey, 'cfg');
  assert.equal(cfg.at, 1000);
  assert.deepEqual(cfg.value, { provider: 'local', theme: 'dark' });
  assert.equal(plan.checksums['forge.cfg'], checksumOf(JSON.stringify({ provider: 'local', theme: 'dark' })));
});

test('a key that is absent is reported as not migrated, not as an error', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': '{}' }) });
  assert.ok(plan.notMigrated.includes('forge.files'), 'an absent key is not a failure');
  assert.equal(plan.refused.length, 0);
});

test('a value that is not JSON is refused with its reason and its size, and is not carried', () => {
  const plan = planImport({ storage: storageOf({ 'forge.hist': 'not json at all' }) });
  const refusal = plan.refused.find((r) => r.key === 'forge.hist');
  assert.ok(refusal, 'the bad value is refused');
  assert.equal(refusal.reason, 'not-json');
  assert.equal(refusal.bytes, 'not json at all'.length);
  assert.ok(!plan.carried.some((c) => c.key === 'forge.hist'), 'and nothing half-carried it');
});

test('a value over the bound is refused rather than half-carried', () => {
  const big = JSON.stringify({ blob: 'x'.repeat(MAX_VALUE_BYTES + 1) });
  const plan = planImport({ storage: storageOf({ 'forge.snaps': big }) });
  const refusal = plan.refused.find((r) => r.key === 'forge.snaps');
  assert.equal(refusal.reason, 'too-large');
  assert.equal(refusal.limit, MAX_VALUE_BYTES);
});

test('forge.files is carried as one row per file with its own checksum, not as one blob', () => {
  const files = { 'index.html': '<h1>hi</h1>', 'style.css': 'body{color:red}' };
  const plan = planImport({ storage: storageOf({ 'forge.files': JSON.stringify(files) }) });
  assert.deepEqual(plan.perFile.map((f) => f.path), ['index.html', 'style.css']);
  assert.equal(plan.perFile[0].bytes, '<h1>hi</h1>'.length);
  assert.equal(plan.perFile[0].checksum, checksumOf('<h1>hi</h1>'));
  assert.equal(plan.totals.perFile, 2);
});

test('the secrets are named as never migrated and are never read', () => {
  let reads = 0;
  const map = new Map([['forge.helper.token', '"secret"'], ['forge.cfg', '{}']]);
  const plan = planImport({ storage: { getItem: (key) => { reads += 1; return map.has(key) ? map.get(key) : null; } } });
  assert.deepEqual(plan.neverMigrate, [...NEVER_MIGRATE]);
  assert.ok(!plan.carried.some((c) => c.key === 'forge.helper.token'), 'a secret is never carried');
  assert.equal(reads, CARRIED_KEYS.length, 'one read per carried key and no read of a secret');
});

test('the plan reports the totals it will be compared on, and they add up', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': '{}', 'forge.hist': 'broken' }) });
  assert.equal(plan.totals.carried, plan.carried.length);
  assert.equal(plan.totals.refused, plan.refused.length);
  assert.equal(plan.totals.notMigrated, plan.notMigrated.length);
  assert.equal(plan.totals.neverMigrate, NEVER_MIGRATE.length);
  assert.ok(plan.dualWritten.includes('forge.mem'), 'the three dual-written keys are named in the plan');
});

test('the plan is deterministic: the same storage gives the same report', () => {
  const storage = storageOf({ 'forge.cfg': '{"a":1}', 'forge.files': '{"b.txt":"b"}' });
  const a = planImport({ storage, now: 5 });
  const b = planImport({ storage, now: 5 });
  assert.deepEqual(a, b);
});

test('a prefix family is enumerated: the keys that carry it are carried, and one that is not there is absent', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': '{}', 'forge.brain.mem.a': '{"x":1}', 'forge.brain.mem.b': '{"x":2}' }) });
  const family = plan.carried.filter((c) => c.key.startsWith('forge.brain.mem.')).map((c) => c.key);
  assert.deepEqual(family.sort(), ['forge.brain.mem.a', 'forge.brain.mem.b'], 'the keys that carry the prefix are the ones carried');
  assert.ok(!plan.notMigrated.some((k) => k === 'forge.brain.mem.'), 'a family with keys in it is not reported as absent');
  assert.equal(plan.totals.carried, plan.carried.length);
});

test('a prefix family with nothing in it is absent, not refused', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': '{}' }) });
  assert.ok(plan.notMigrated.includes('forge.brain.mem.'), 'an empty family is not in this browser');
  assert.equal(plan.refused.filter((r) => r.reason === 'not-enumerated').length, 0);
});

test('a storage that cannot be walked refuses the family instead of calling it absent', () => {
  const plan = planImport({ storage: blindStorageOf({ 'forge.cfg': '{}' }) });
  const refusal = plan.refused.find((r) => r.key === 'forge.brain.mem.');
  assert.ok(refusal, 'the family is refused');
  assert.equal(refusal.reason, 'not-enumerated');
  assert.ok(!plan.notMigrated.includes('forge.brain.mem.'), 'it is not reported as absent when nobody looked');
});
