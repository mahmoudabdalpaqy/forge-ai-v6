// tests/persistence/import-apply.test.js
// The apply half, judged by what it does to a target that already holds work: a damaged source must leave the target exactly as
// it was, and an interruption in the middle must leave the target readable and let the next open finish or abandon the import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planImport, checksumOf } from '../../packages/persistence/import-v5.js';
import { applyImport, recoverImport, STAGING_PREFIX, COMMIT_KEY } from '../../packages/persistence/import-apply.js';

function storageOf(entries = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    keys: () => [...map.keys()],
  };
}

const source = () => storageOf({
  'forge.cfg': JSON.stringify({ theme: 'dark', provider: 'local' }),
  'forge.files': JSON.stringify({ 'src/a.js': 'console.log(1)', 'src/b.js': 'console.log(2)' }),
  'forge.v6.planning': JSON.stringify({ phase: 'build' }),
});

test('an intact plan lands whole, and its staging and commit record are gone afterwards', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const plan = planImport({ storage: source(), now: 1000 });
  const result = applyImport({ plan, target, now: 2000 });
  assert.equal(result.applied, true);
  assert.equal(result.wrote, plan.carried.length);
  assert.deepEqual(JSON.parse(target.getItem('forge.cfg')), { theme: 'dark', provider: 'local' });
  assert.deepEqual(JSON.parse(target.getItem('forge.files')), { 'src/a.js': 'console.log(1)', 'src/b.js': 'console.log(2)' });
  assert.equal(target.keys().filter((k) => k.startsWith(STAGING_PREFIX)).length, 0, 'no staging left behind');
  assert.equal(target.getItem(COMMIT_KEY), null, 'no commit record left behind');
});

test('a source whose bytes no longer match their checksum writes nothing at all', () => {
  const plan = planImport({ storage: source(), now: 1000 });
  // A truncated value: the plan read the whole record, but what reaches apply is a fragment.
  const damaged = { ...plan, carried: plan.carried.map((c) => (c.key === 'forge.files' ? { ...c, value: { 'src/a.js': 'conso' } } : c)) };
  const before = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }), 'forge.files': JSON.stringify({ 'src/keep.js': 'keep' }) });
  const realKeys = (s) => new Map([...s.map].filter(([k]) => !k.startsWith(STAGING_PREFIX)));
  const snapshot = realKeys(before);
  const result = applyImport({ plan: damaged, target: before, now: 2000 });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'checksum-mismatch');
  assert.equal(result.wrote, 0);
  assert.deepEqual(realKeys(before), snapshot, 'every real key is exactly as it was');
  assert.equal(before.getItem(COMMIT_KEY), null, 'and nothing was decided');
});

test('a source the plan already refused is not applied, even partially', () => {
  const plan = planImport({ storage: storageOf({ 'forge.cfg': '{"theme":', 'forge.files': '{}' }), now: 1000 });
  assert.ok(plan.refused.length > 0, 'a truncated JSON value is refused at plan time');
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const snapshot = new Map(target.map);
  const result = applyImport({ plan, target, now: 2000 });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'source-refused');
  assert.deepEqual(new Map(target.map), snapshot);
});

test('an interruption while staging leaves the real keys untouched and the next open throws the staging away', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const realBefore = new Map([...target.map].filter(([k]) => !k.startsWith(STAGING_PREFIX)));
  let writes = 0;
  const failing = { ...target, setItem: (key, value) => { writes += 1; if (writes === 2) throw new Error('device went away'); target.setItem(key, value); } };
  const plan = planImport({ storage: source(), now: 1000 });
  assert.throws(() => applyImport({ plan, target: failing, now: 2000 }), /device went away/);
  assert.deepEqual(new Map([...target.map].filter(([k]) => !k.startsWith(STAGING_PREFIX))), realBefore, 'not one real key was written');
  assert.equal(target.getItem(COMMIT_KEY), null, 'nothing was decided');
  const recovery = recoverImport(target);
  assert.equal(recovery.resumed, false);
  assert.ok(recovery.discarded >= 1, 'the staged fragment is discarded');
  assert.equal(target.keys().filter((k) => k.startsWith(STAGING_PREFIX)).length, 0);
});

test('an interruption after the commit point leaves the target readable, and the next open finishes the import', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const plan = planImport({ storage: source(), now: 1000 });
  let realWrites = 0;
  const failing = {
    ...target,
    setItem: (key, value) => {
      if (!key.startsWith(STAGING_PREFIX) && key !== COMMIT_KEY) {
        realWrites += 1;
        if (realWrites === 2) throw new Error('power cut mid-copy');
      }
      target.setItem(key, value);
    },
  };
  assert.throws(() => applyImport({ plan, target: failing, now: 2000 }), /power cut mid-copy/);
  // Readable: every real key is its old value or its new one, never a fragment.
  for (const key of ['forge.cfg', 'forge.files', 'forge.v6.planning']) {
    const raw = target.getItem(key);
    assert.doesNotThrow(() => JSON.parse(raw), `${key} still parses`);
  }
  assert.ok(target.getItem(COMMIT_KEY), 'the import was decided before the copy started');
  const recovery = recoverImport(target);
  assert.equal(recovery.resumed, true);
  assert.equal(recovery.applied, true, 'the next open completes the copy from the staged values');
  assert.deepEqual(JSON.parse(target.getItem('forge.files')), { 'src/a.js': 'console.log(1)', 'src/b.js': 'console.log(2)' });
  assert.deepEqual(JSON.parse(target.getItem('forge.cfg')), { theme: 'dark', provider: 'local' });
  assert.equal(target.keys().filter((k) => k.startsWith(STAGING_PREFIX)).length, 0);
  assert.equal(target.getItem(COMMIT_KEY), null);
});

test('a commit record that cannot be read is dropped, and nothing is written over the user\'s work', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }), [COMMIT_KEY]: 'not json' });
  const recovery = recoverImport(target);
  assert.equal(recovery.resumed, false);
  assert.equal(target.getItem(COMMIT_KEY), null);
  assert.deepEqual(JSON.parse(target.getItem('forge.cfg')), { theme: 'light' });
});

test('the checksum the plan records is the one apply checks, so a plan cannot carry a value it did not read', () => {
  const plan = planImport({ storage: source(), now: 1000 });
  const key = 'forge.cfg';
  assert.equal(plan.checksums[key], checksumOf(JSON.stringify(plan.carried.find((c) => c.key === key).value)));
});
