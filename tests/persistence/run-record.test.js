// tests/persistence/run-record.test.js
// Journal over the key store, content-addressed artifacts, manifests that name the head hash. Real chain, real sha256, memory key store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { openStoredJournal, openArtifacts, openManifests, JOURNAL_KEY, ARTIFACT_PREFIX } from '../../packages/persistence/run-record.js';

const hash = (t) => createHash('sha256').update(t).digest('hex');
async function rig(capBytes) {
  const store = memoryKeyStore();
  const j = await openStoredJournal({ store, hash });
  const artifacts = openArtifacts({ store, hash, journal: j.journal, capBytes });
  const manifests = openManifests({ store, hash, journal: j.journal, artifacts });
  return { store, j, artifacts, manifests };
}

test('the journal survives a reopen: what was appended and flushed is there, chain intact', async () => {
  const { store, j } = await rig();
  j.journal.append('run-created', { id: 'r1' }); j.journal.append('step', { n: 1 });
  await j.flush();
  const again = await openStoredJournal({ store, hash });
  assert.equal(again.journal.verify().ok, true);
  assert.deepEqual(again.journal.records().map((r) => r.type), ['run-created', 'step']);
});

test('a failed write is named and refuses the next append; a reopen shows only what really landed', async () => {
  const { store, j } = await rig();
  j.journal.append('run-created', {}); await j.flush();
  const real = store.set; store.set = async () => { throw Object.assign(new Error('x'), { reason: 'write-failed' }); };
  j.journal.append('step', { n: 1 });
  await assert.rejects(() => j.flush(), (e) => e.reason === 'write-failed');
  assert.throws(() => j.journal.append('step', { n: 2 }), (e) => e.reason === 'write-failed');
  store.set = real;
  const again = await openStoredJournal({ store, hash });
  assert.equal(again.journal.records().length, 1);
});

test('an artifact is named by its sha256, stored once, and read back verified', async () => {
  const { artifacts, store } = await rig();
  const a = await artifacts.put('hello'); const b = await artifacts.put('hello');
  assert.equal(a, hash('hello')); assert.equal(a, b);
  assert.equal((await store.keys()).filter((k) => k.startsWith(ARTIFACT_PREFIX)).length, 1);
  assert.equal(await artifacts.get(a), 'hello');
  assert.equal(await artifacts.get(hash('nope')), null);
});

test('an artifact whose bytes changed is refused on read, not returned', async () => {
  const { artifacts, store } = await rig();
  const a = await artifacts.put('hello');
  await store.set(ARTIFACT_PREFIX + a, 'hellO');
  await assert.rejects(() => artifacts.get(a), (e) => e.reason === 'artifact-altered');
});

test('a write that does not land is refused at put', async () => {
  const { artifacts, store } = await rig();
  store.set = async () => {};
  await assert.rejects(() => artifacts.put('x'), (e) => e.reason === 'write-not-verified');
});

test('over the cap evicts the oldest unpinned, journals it first, and spares the pinned and the new one', async () => {
  const { artifacts, j } = await rig(12);
  const a = await artifacts.put('aaaaa'); const p = await artifacts.put('ppppp', { pin: true });
  const c = await artifacts.put('ccccc');
  assert.deepEqual((await artifacts.list()).sort(), [p, c].sort());
  assert.equal(await artifacts.get(a), null);
  const ev = j.journal.records().filter((r) => r.type === 'artifact-evicted');
  assert.deepEqual(ev.map((r) => r.data.sha256), [a]);
  await assert.rejects(() => artifacts.put('x'.repeat(13)), (e) => e.reason === 'over-cap');
});

test('a manifest agrees with the journal and artifacts it names; an evicted one is reported as evicted, not as lost', async () => {
  const { artifacts, manifests, j } = await rig(12);
  j.journal.append('run-created', {});
  const a = await artifacts.put('aaaaa');
  const m = await manifests.write({ artifacts: [a], schemaVersion: 1 });
  assert.equal(m.seq, 1);
  const ok = await manifests.check(1, artifacts);
  assert.deepEqual([ok.ok, ok.artifacts[a]], [true, 'present']);
  await artifacts.put('bbbbb'); await artifacts.put('ccccc');
  const after = await manifests.check(1, artifacts);
  assert.equal(after.artifacts[a], 'evicted'); assert.equal(after.ok, true); assert.equal(after.evictedNote, true);
});

test('a journal cut back below the manifest fails the check, and so does a different chain of the same length', async () => {
  const { store, j, artifacts, manifests } = await rig();
  j.journal.append('run-created', {}); j.journal.append('step', { n: 1 }); j.journal.append('step', { n: 2 });
  await manifests.write({ artifacts: [], schemaVersion: 1 });
  await j.flush();
  const lines = (await store.get(JOURNAL_KEY)).split('\n');
  await store.set(JOURNAL_KEY, lines.slice(0, 2).join('\n'));
  const cut = await openStoredJournal({ store, hash });
  const m2 = openManifests({ store, hash, journal: cut.journal });
  assert.ok((await m2.check(1, artifacts)).problems.includes('journal-shorter-than-manifest'));
  // same length, other content, validly re-chained from genesis: head hash differs
  const other = await openStoredJournal({ store: memoryKeyStore(), hash });
  other.journal.append('run-created', {}); other.journal.append('step', { n: 9 }); other.journal.append('step', { n: 2 });
  const m3 = openManifests({ store, hash, journal: other.journal });
  assert.ok((await m3.check(1, artifacts)).problems.includes('journal-head-differs'));
});

test('an altered manifest, an altered artifact and a missing one are each named', async () => {
  const { store, j, artifacts, manifests } = await rig();
  j.journal.append('run-created', {});
  const a = await artifacts.put('aaaaa');
  await manifests.write({ artifacts: [a, hash('ghost')], schemaVersion: 1 });
  let r = await manifests.check(1, artifacts);
  assert.deepEqual(r.problems, ['artifact-missing']);
  await store.set(ARTIFACT_PREFIX + a, 'zzzzz');
  r = await manifests.check(1, artifacts);
  assert.ok(r.problems.includes('artifact-altered'));
  const raw = JSON.parse(await store.get('forge.v6.manifest.1')); raw.schemaVersion = 2;
  await store.set('forge.v6.manifest.1', JSON.stringify(raw));
  assert.ok((await manifests.check(1, artifacts)).problems.includes('manifest-altered'));
  assert.deepEqual((await manifests.check(7, artifacts)).problems, ['manifest-missing']);
});

test('a manifest cannot be written for an empty journal', async () => {
  const { manifests } = await rig();
  await assert.rejects(() => manifests.write({ schemaVersion: 1 }), (e) => e.reason === 'empty-journal');
});

test('a pinned artifact that is the OLDEST is still kept; when only pinned ones fill the cap the put is refused', async () => {
  const { artifacts } = await rig(12);
  const p = await artifacts.put('ppppp', { pin: true });
  await artifacts.put('aaaaa');
  await artifacts.put('ccccc');
  assert.equal(await artifacts.get(p), 'ppppp');
  const q = await rig(8);
  await q.artifacts.put('ppppp', { pin: true });
  await assert.rejects(() => q.artifacts.put('qqqqq', { pin: true }), (e) => e.reason === 'pinned-over-cap');
});
