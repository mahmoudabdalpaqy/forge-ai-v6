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

// The rollback path, which only matters when the commit record itself is damaged at the moment the target is part way through
// its copy: without it the target stays a mixture of the old project and the new one, with no way back.
test('a damaged commit record at the mid-copy moment puts the old set back byte for byte', () => {
  const oldCfg = JSON.stringify({ theme: 'light' });
  const oldFiles = JSON.stringify({ 'src/keep.js': 'keep' });
  const target = storageOf({ 'forge.cfg': oldCfg, 'forge.files': oldFiles });
  const plan = planImport({ storage: source(), now: 1000 });
  let realWrites = 0;
  const failing = {
    ...target,
    setItem: (key, value) => {
      if (!key.startsWith(STAGING_PREFIX) && key !== COMMIT_KEY) { realWrites += 1; if (realWrites === 2) throw new Error('power cut mid-copy'); }
      target.setItem(key, value);
    },
  };
  assert.throws(() => applyImport({ plan, target: failing, now: 2000 }), /power cut mid-copy/);
  // forge.cfg was already overwritten with the new value; the record that would finish the job is now unreadable.
  target.setItem(COMMIT_KEY, 'not json');
  const recovery = recoverImport(target);
  assert.equal(recovery.rolledBack, plan.carried.length);
  assert.equal(target.getItem('forge.cfg'), oldCfg, 'byte for byte, not merely equal as JSON');
  assert.equal(target.getItem('forge.files'), oldFiles);
  assert.equal(target.getItem('forge.v6.planning'), null, 'a key that was absent before the import is absent again');
  assert.equal(target.keys().filter((k) => k.startsWith(STAGING_PREFIX)).length, 0);
  assert.equal(target.getItem(COMMIT_KEY), null);
});

test('a rollback interrupted part way still reaches the old set at the next open', () => {
  const oldCfg = JSON.stringify({ theme: 'light' });
  const target = storageOf({ 'forge.cfg': oldCfg });
  const plan = planImport({ storage: source(), now: 1000 });
  // Reach the real mid-copy state: staging written, one real key copied, the copy interrupted.
  let realWrites = 0;
  const failing = {
    ...target,
    setItem: (key, value) => {
      if (!key.startsWith(STAGING_PREFIX) && key !== COMMIT_KEY) { realWrites += 1; if (realWrites === 2) throw new Error('power cut mid-copy'); }
      target.setItem(key, value);
    },
  };
  assert.throws(() => applyImport({ plan, target: failing, now: 2000 }), /power cut mid-copy/);
  target.setItem(COMMIT_KEY, 'not json');
  // Now interrupt the rollback itself, on its first restore.
  let restores = 0;
  const rollbackFailing = { ...target, setItem: (key, value) => { if (!key.startsWith(STAGING_PREFIX) && key !== COMMIT_KEY) { restores += 1; if (restores === 1) throw new Error('power cut during rollback'); } target.setItem(key, value); } };
  assert.throws(() => recoverImport(rollbackFailing), /power cut during rollback/);
  const second = recoverImport(target);
  assert.ok(second.rolledBack >= 1, 'the second open runs the rollback again');
  assert.equal(target.getItem('forge.cfg'), oldCfg);
  assert.equal(target.getItem('forge.files'), null);
  assert.equal(target.getItem('forge.v6.planning'), null);
  assert.equal(target.keys().filter((k) => k.startsWith(STAGING_PREFIX)).length, 0);
});

test('a damaged envelope as well as a damaged commit record writes nothing and says so', () => {
  const oldCfg = JSON.stringify({ theme: 'light' });
  const target = storageOf({ 'forge.cfg': oldCfg });
  const plan = planImport({ storage: source(), now: 1000 });
  // The mid-copy state again: staging present, values already copied, commit record unreadable.
  target.setItem(STAGING_PREFIX + 'imp-y.forge.cfg', JSON.stringify({ key: 'forge.cfg', v: JSON.stringify(plan.carried.find((c) => c.key === 'forge.cfg').value), c: plan.checksums['forge.cfg'], p: oldCfg, had: true }));
  target.setItem(STAGING_PREFIX + 'imp-y.forge.files', 'torn');
  target.setItem('forge.cfg', JSON.stringify({ theme: 'dark', provider: 'local' }));
  target.setItem(COMMIT_KEY, 'not json');
  const mixed = target.getItem('forge.cfg');
  const recovery = recoverImport(target);
  assert.equal(recovery.blocked, 'rollback-unavailable');
  assert.equal(target.getItem('forge.cfg'), mixed, 'nothing further is written: a partial rollback would be worse than the mixture');
  assert.ok(target.getItem(COMMIT_KEY), 'and the evidence of the unfinished import is left for the next open to retry');
  assert.equal(target.getItem(STAGING_PREFIX + 'imp-y.forge.cfg') !== null, true, 'the readable envelope is kept too');
});

test('an import writes the raw copies of the three dual-written keys as well as the repository', async () => {
  const { createDualWriter } = await import('../../packages/persistence/dual-write.js');
  const raw = storageOf({ 'forge.mem': 'old note' });
  const target = storageOf();
  const dual = createDualWriter({ raw, store: target });
  const plan = planImport({ storage: storageOf({ 'forge.mem': JSON.stringify('a note'), 'forge.cfg': JSON.stringify({ theme: 'dark' }) }), now: 1000 });
  const result = applyImport({ plan, target, now: 2000, dual });
  assert.equal(result.applied, true);
  assert.equal(raw.getItem('forge.mem'), JSON.stringify('a note'), 'the V5 reader sees the imported value');
  assert.equal(target.getItem('forge.mem'), JSON.stringify('a note'));
  assert.equal(raw.getItem('forge.cfg'), null, 'a key that is not dual-written is not copied back to the raw path');
});

test('a previous value whose checksum does not match is not written back: the key joins the blocked set', () => {
  const oldCfg = JSON.stringify({ theme: 'light' });
  const target = storageOf({ 'forge.cfg': oldCfg });
  const plan = planImport({ storage: source(), now: 1000 });
  // Reach the mid-copy state, then damage only the previous value inside the envelope.
  let realWrites = 0;
  const failing = { ...target, setItem: (key, value) => { if (!key.startsWith(STAGING_PREFIX) && key !== COMMIT_KEY) { realWrites += 1; if (realWrites === 2) throw new Error('power cut mid-copy'); } target.setItem(key, value); } };
  assert.throws(() => applyImport({ plan, target: failing, now: 2000 }), /power cut mid-copy/);
  const stageKey = target.keys().find((k) => k.startsWith(STAGING_PREFIX) && k.endsWith('forge.cfg'));
  const envelope = JSON.parse(target.getItem(stageKey));
  envelope.p = JSON.stringify({ theme: 'corrupted' });
  target.setItem(stageKey, JSON.stringify(envelope));
  target.setItem(COMMIT_KEY, 'not json');
  const mixed = target.getItem('forge.cfg');
  const recovery = recoverImport(target);
  assert.equal(recovery.blocked, 'rollback-unavailable', 'a previous value that cannot be trusted blocks the rollback');
  assert.equal(target.getItem('forge.cfg'), mixed, 'the corrupted previous value was not written over the key');
});

test('a crash between deleting the envelopes and deleting the commit record finishes the import instead of crying damage', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const plan = planImport({ storage: source(), now: 1000 });
  applyImport({ plan, target, now: 2000, id: 'imp-done' });
  // The copy completed; the crash landed after the envelopes went and before the commit record did. That state is rebuilt here
  // because the happy path cleared it: the values are in place, no envelopes, and a commit record naming them.
  const entries = plan.carried.map((c) => ({ key: c.key, stageKey: STAGING_PREFIX + 'imp-done.' + c.key, checksum: checksumOf(JSON.stringify(c.value)) }));
  target.setItem(COMMIT_KEY, JSON.stringify({ id: 'imp-done', at: 2000, entries }));
  const recovery = recoverImport(target);
  assert.equal(recovery.applied, true, 'the data is complete and new, so the import is finished, not reported as stopped part way');
  assert.equal(recovery.blocked, undefined);
  assert.equal(target.getItem(COMMIT_KEY), null);
  assert.deepEqual(JSON.parse(target.getItem('forge.cfg')), { theme: 'dark', provider: 'local' });
});

test('an absent envelope whose real key does not match the commit record is still the damaged case', () => {
  const target = storageOf({ 'forge.cfg': JSON.stringify({ theme: 'light' }) });
  const plan = planImport({ storage: source(), now: 1000 });
  applyImport({ plan, target, now: 2000, id: 'imp-half' });
  const entries = plan.carried.map((c) => ({ key: c.key, stageKey: STAGING_PREFIX + 'imp-half.' + c.key, checksum: checksumOf(JSON.stringify(c.value)) }));
  target.setItem(COMMIT_KEY, JSON.stringify({ id: 'imp-half', at: 2000, entries }));
  // Half the copy never landed: the real key is still the old value.
  target.setItem('forge.cfg', JSON.stringify({ theme: 'light' }));
  const recovery = recoverImport(target);
  assert.equal(recovery.blocked, 'staged-damaged');
  assert.equal(recovery.applied, false);
});
