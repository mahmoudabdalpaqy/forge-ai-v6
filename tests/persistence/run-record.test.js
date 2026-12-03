// tests/persistence/run-record.test.js
// Journal over the key store, content-addressed artifacts, manifests that name the head hash. Real chain, real sha256, memory key store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memoryKeyStore } from '../../packages/persistence/key-store.js';
import { openStoredJournal, openArtifacts, openManifests, JOURNAL_KEY, ARTIFACT_PREFIX, ARTIFACT_INDEX_KEY } from '../../packages/persistence/run-record.js';

const hash = (t) => createHash('sha256').update(t).digest('hex');
async function rig(capBytes, stepTimeoutMs) {
  const store = memoryKeyStore();
  const j = await openStoredJournal({ store, hash, stepTimeoutMs });
  const artifacts = openArtifacts({ store, hash, journal: j.journal, flush: j.flush, capBytes, stepTimeoutMs });
  const manifests = openManifests({ store, hash, journal: j.journal, artifacts, stepTimeoutMs });
  return { store, j, artifacts, manifests };
}

test('the journal survives a reopen: what was appended and flushed is there, chain intact', async () => {
  const { store, j } = await rig();
  j.journal.append('run-created', { id: 'r1' }); j.journal.append('step', { n: 1 });
  await j.flush(); await j.close();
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
  store.set = real; await j.close();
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

test('a manifest agrees with the journal and artifacts it names; an evicted one is reported as evicted (not lost) and is NOT ok to restore from', async () => {
  const { artifacts, manifests, j } = await rig(12);
  j.journal.append('run-created', {});
  const a = await artifacts.put('aaaaa');
  const m = await manifests.write({ artifacts: [a], schemaVersion: 1 });
  assert.equal(m.seq, 1);
  const ok = await manifests.check(1, artifacts);
  assert.deepEqual([ok.ok, ok.artifacts[a]], [true, 'present']);
  await artifacts.put('bbbbb'); await artifacts.put('ccccc');
  const after = await manifests.check(1, artifacts);
  assert.equal(after.artifacts[a], 'evicted'); assert.equal(after.ok, false); assert.ok(after.problems.includes('artifact-evicted'));
});

test('a journal cut back below the manifest fails the check, and so does a different chain of the same length', async () => {
  const { store, j, artifacts, manifests } = await rig();
  j.journal.append('run-created', {}); j.journal.append('step', { n: 1 }); j.journal.append('step', { n: 2 });
  await manifests.write({ artifacts: [], schemaVersion: 1 });
  await j.flush();
  const lines = (await store.get(JOURNAL_KEY)).split('\n');
  await store.set(JOURNAL_KEY, lines.slice(0, 2).join('\n'));
  await j.close();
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

// ---- the seven breaks the reviewer reproduced on e7f5d95. Each test replays that exact sequence. ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('review 1: a pin that lands while another put is mid-flight is not undone by that put (stale index read)', async () => {
  const { store, artifacts, j } = await rig(12);
  const A = await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  const realGet = store.get; let first = true;
  store.get = async (k) => { if (k === ARTIFACT_INDEX_KEY && first) { first = false; const v = await realGet(k); await sleep(30); return v; } return realGet(k); };
  const c = artifacts.put('ccccc');
  const pin = artifacts.put('aaaaa', { pin: true });
  await Promise.all([c, pin]);
  store.get = realGet;
  assert.equal(await artifacts.get(A), 'aaaaa', 'the pinned artifact is still there');
  const idx = JSON.parse(await store.get(ARTIFACT_INDEX_KEY));
  assert.equal(idx[A].pinned, true, 'and still pinned in the index');
  void j;
});

test('review 2: a put that is refused changes nothing (no unpinned artifact is removed on the way to the refusal)', async () => {
  const { store, artifacts, j } = await rig(40);
  await artifacts.put('p'.repeat(30), { pin: true });
  const B = await artifacts.put('b'.repeat(10));
  await assert.rejects(() => artifacts.put('n'.repeat(20)), (e) => e.reason === 'pinned-over-cap');
  assert.equal(await artifacts.get(B), 'b'.repeat(10));
  assert.ok((await artifacts.list()).includes(B));
  assert.equal(j.journal.records().filter((r) => r.type === 'artifact-evicted').length, 0);
  assert.equal((await store.keys()).filter((k) => k.startsWith(ARTIFACT_PREFIX)).length, 2);
});

test('review 3: if the journal cannot be written, the bytes are not removed and the put fails', async () => {
  const { store, artifacts } = await rig(12);
  const A = await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  const realSet = store.set; store.set = async (k, v) => { if (k === JOURNAL_KEY) throw Object.assign(new Error('x'), { reason: 'write-failed' }); return realSet(k, v); };
  await assert.rejects(() => artifacts.put('ccccc'));
  store.set = realSet;
  assert.equal(await artifacts.get(A), 'aaaaa', 'the oldest artifact survives a journal that did not land');
});

test('review 4: if the removal fails after the eviction was journalled, the journal says so and the artifact still reads as present', async () => {
  const { store, artifacts, j, manifests } = await rig(12);
  const A = await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  j.journal.append('run-created', {});
  await manifests.write({ artifacts: [A], schemaVersion: 1 });
  const realRemove = store.remove; store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX)) throw new Error('nope'); return realRemove(k); };
  await assert.rejects(() => artifacts.put('ccccc'));
  store.remove = realRemove;
  assert.ok(j.journal.records().some((r) => r.type === 'artifact-evict-failed' && r.data.sha256 === A));
  const r = await manifests.check(1, artifacts);
  assert.equal(r.artifacts[A], 'present');
  assert.equal(r.ok, true);
});

test('review 5: five concurrent puts leave five artifacts, all indexed', async () => {
  const { store, artifacts } = await rig();
  const realGet = store.get;
  store.get = async (k) => { await sleep(Math.floor(Math.random() * 5)); return realGet(k); };
  const shas = await Promise.all(['one', 'two', 'three', 'four', 'five'].map((t) => artifacts.put(t)));
  store.get = realGet;
  assert.equal(Object.keys(JSON.parse(await store.get(ARTIFACT_INDEX_KEY))).length, 5);
  assert.deepEqual((await artifacts.list()).sort(), shas.sort());
});

test('review 7a: two concurrent manifest writes make two manifests', async () => {
  const { store, j, manifests } = await rig();
  j.journal.append('run-created', {});
  const realGet = store.get; store.get = async (k) => { await sleep(3); return realGet(k); };
  const [a, b] = await Promise.all([manifests.write({ schemaVersion: 1 }), manifests.write({ schemaVersion: 1 })]);
  store.get = realGet;
  assert.notEqual(a.n, b.n);
  assert.ok((await store.get('forge.v6.manifest.1')) && (await store.get('forge.v6.manifest.2')));
});

test('review 7b: a second journal on the same key is refused while the first is open, and allowed after it closes', async () => {
  const { store, j } = await rig();
  await assert.rejects(() => openStoredJournal({ store, hash }), (e) => e.reason === 'second-instance');
  await j.close();
  const again = await openStoredJournal({ store, hash });
  assert.equal(again.journal.verify().ok, true);
});

// ---- mutants that SURVIVED the first fix, and the tests that kill them ----
test('survivor 1: after a failed removal, bytes that turn out to be gone are "missing", not "evicted" (the journal retracted the eviction)', async () => {
  const { store, artifacts, j, manifests } = await rig(12);
  const A = await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  j.journal.append('run-created', {});
  await manifests.write({ artifacts: [A], schemaVersion: 1 });
  const realRemove = store.remove; store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX)) throw new Error('nope'); return realRemove(k); };
  await assert.rejects(() => artifacts.put('ccccc'));
  store.remove = realRemove;
  await store.remove(ARTIFACT_PREFIX + A);
  const r = await manifests.check(1, artifacts);
  assert.equal(r.artifacts[A], 'missing');
  assert.ok(r.problems.includes('artifact-missing'));
});

test('survivor 2: a failed put leaves no trace of the new artifact, in the store or the index', async () => {
  for (const mode of ['journal', 'remove']) {
    const { store, artifacts } = await rig(12);
    await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
    const C = hash('ccccc');
    const realSet = store.set; const realRemove = store.remove;
    if (mode === 'journal') store.set = async (k, v) => { if (k === JOURNAL_KEY) throw new Error('x'); return realSet(k, v); };
    else store.remove = async (k) => { if (k !== ARTIFACT_PREFIX + C && k.startsWith(ARTIFACT_PREFIX)) throw new Error('x'); return realRemove(k); };
    await assert.rejects(() => artifacts.put('ccccc'));
    store.set = realSet; store.remove = realRemove;
    assert.equal(await store.get(ARTIFACT_PREFIX + C), null, `${mode}: bytes gone`);
    assert.ok(!(await artifacts.list()).includes(C), `${mode}: not indexed`);
  }
});

test('survivor 3: the manifest counter write is serialised with puts and with itself (a write queued behind a slow put waits for it)', async () => {
  const { store, artifacts, manifests, j } = await rig();
  j.journal.append('run-created', {});
  const realSet = store.set; const order = [];
  store.set = async (k, v) => { if (k === ARTIFACT_INDEX_KEY) { await sleep(25); order.push('index'); } return realSet(k, v); };
  const put = artifacts.put('slow');
  const mw = manifests.write({ schemaVersion: 1 }).then(() => order.push('manifest'));
  await Promise.all([put, mw]); store.set = realSet;
  assert.deepEqual(order, ['index', 'manifest']);
});

// ---- second review of b4ef23f: four more, each replayed red first ----
const hang = () => new Promise(() => {});
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => 'STILL-PENDING')]);

test('review B1: a store call that never settles fails the step with a named error and frees the queue', async () => {
  const { store, artifacts, manifests, j } = await rig(12, 60);
  await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  j.journal.append('run-created', {});
  const realRemove = store.remove; store.remove = (k) => (k.startsWith(ARTIFACT_PREFIX) ? hang() : realRemove(k));
  const stuck = await within(artifacts.put('ccccc').then(() => 'resolved', (e) => e.reason), 1000);
  assert.equal(stuck, 'timed-out', 'the hung step ends with a named error');
  store.remove = realRemove;
  assert.notEqual(await within(manifests.write({ schemaVersion: 1 }).then(() => 'ok', (e) => e.reason), 1000), 'STILL-PENDING', 'a later manifest write is not wedged');
  assert.notEqual(await within(artifacts.list().then(() => 'ok'), 1000), 'STILL-PENDING', 'nor is list');
  assert.notEqual(await within(artifacts.put('ddddd').then(() => 'ok', (e) => e.reason), 1000), 'STILL-PENDING', 'nor a later put');
});

test('review B1b: a journal write that never settles fails flush with a named error instead of hanging', async () => {
  const { store, j } = await rig(undefined, 60);
  j.journal.append('run-created', {});
  store.set = (k, v) => (k === JOURNAL_KEY ? hang() : Promise.resolve());
  const r = await within(j.flush().then(() => 'ok', (e) => e.reason), 1000);
  assert.equal(r, 'write-failed');
});

test('review B2: a put whose read-back fails, or whose first index write fails, leaves none of its bytes', async () => {
  for (const mode of ['readback', 'index']) {
    const { store, artifacts } = await rig(100);
    await artifacts.put('aaaaa');
    const before = await store.get(ARTIFACT_INDEX_KEY);
    const C = hash('ccccc');
    const realGet = store.get; const realSet = store.set;
    if (mode === 'readback') store.get = async (k) => (k === ARTIFACT_PREFIX + C ? 'something else' : realGet(k));
    else store.set = async (k, v) => { if (k === ARTIFACT_INDEX_KEY) throw new Error('x'); return realSet(k, v); };
    await assert.rejects(() => artifacts.put('ccccc'));
    store.get = realGet; store.set = realSet;
    assert.equal(await store.get(ARTIFACT_PREFIX + C), null, `${mode}: no bytes left`);
    assert.equal(await store.get(ARTIFACT_INDEX_KEY), before, `${mode}: index as found`);
  }
});

test('review B3: a put whose second removal fails leaves the store exactly as it found it, and writes its index before any removal', async () => {
  const { store, artifacts, j } = await rig(25);
  const A = await artifacts.put('a'.repeat(10)); const B = await artifacts.put('b'.repeat(10));
  const before = await store.get(ARTIFACT_INDEX_KEY);
  const ops = []; const realSet = store.set; const realRemove = store.remove;
  let removals = 0;
  store.set = async (k, v) => { if (k === ARTIFACT_INDEX_KEY) ops.push('index'); return realSet(k, v); };
  store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && k !== ARTIFACT_PREFIX + hash('c'.repeat(20))) { ops.push('remove'); removals += 1; if (removals === 2) throw new Error('x'); } return realRemove(k); };
  await assert.rejects(() => artifacts.put('c'.repeat(20)));
  store.set = realSet; store.remove = realRemove;
  assert.ok(ops.indexOf('index') < ops.indexOf('remove'), 'the new index entry is written before the first removal');
  assert.equal(await artifacts.get(A), 'a'.repeat(10)); assert.equal(await artifacts.get(B), 'b'.repeat(10));
  assert.equal(await store.get(ARTIFACT_PREFIX + hash('c'.repeat(20))), null);
  assert.equal(await store.get(ARTIFACT_INDEX_KEY), before);
  const failed = j.journal.records().filter((r) => r.type === 'artifact-evict-failed').map((r) => r.data.sha256).sort();
  assert.deepEqual(failed, [A, B].sort(), 'every eviction the journal announced is retracted');
});

test('review B4: a closed journal instance refuses every write, so a new instance cannot lose a step to it', async () => {
  const { store, j } = await rig();
  j.journal.append('run-created', {}); await j.flush();
  await j.close();
  const b = await openStoredJournal({ store, hash });
  assert.throws(() => j.journal.append('stale', {}), (e) => e.reason === 'closed');
  await assert.rejects(() => j.flush(), (e) => e.reason === 'closed');
  b.journal.append('step', { n: 1 }); await b.flush(); await b.close();
  const c = await openStoredJournal({ store, hash });
  assert.deepEqual(c.journal.records().map((r) => r.type), ['run-created', 'step']);
  assert.equal(c.journal.verify().ok, true);
});

test('review B6: asking for an artifact again refreshes its place in the eviction order', async () => {
  const { artifacts } = await rig(12);
  const A = await artifacts.put('aaaaa'); const B = await artifacts.put('bbbbb');
  await artifacts.put('aaaaa');
  await artifacts.put('ccccc');
  assert.equal(await artifacts.get(A), 'aaaaa'); assert.equal(await artifacts.get(B), null);
});

// ---- mutants that SURVIVED the second fix, and the tests that kill them ----
test('survivor B-a: a step that timed out cannot write once the next step has begun (its store handle is cut off)', async () => {
  const { store, artifacts } = await rig(12, 60);
  await artifacts.put('aaaaa'); await artifacts.put('bbbbb');
  let release; const gate = new Promise((r) => { release = r; });
  const realRemove = store.remove; let first = true;
  store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && first) { first = false; await gate; } return realRemove(k); };
  await assert.rejects(() => artifacts.put('ccccc'), (e) => e.reason === 'timed-out');
  release(); await sleep(40);
  store.remove = realRemove;
  await artifacts.reconcileAll();
  const D = await artifacts.put('ddddd');
  await sleep(40);
  assert.ok((await artifacts.list()).includes(D), 'the later put is still indexed after the abandoned step has run out');
  assert.equal(await artifacts.get(D), 'ddddd');
});

test('survivor B-b: close() waits for the instance\'s queued writes, and the key stays taken until they have landed', async () => {
  const { store, j } = await rig();
  const realSet = store.set; store.set = async (k, v) => { if (k === JOURNAL_KEY) await sleep(30); return realSet(k, v); };
  j.journal.append('run-created', {});
  const closing = j.close();
  await assert.rejects(() => openStoredJournal({ store, hash }), (e) => e.reason === 'second-instance');
  await closing;
  store.set = realSet;
  const again = await openStoredJournal({ store, hash });
  assert.deepEqual(again.journal.records().map((r) => r.type), ['run-created']);
});

// ---- third review: a deadline cannot cancel a call already handed to the store, so after one the store is SUSPECT ----
// (The reviewer's probe file t.mjs was not given to me; T1/T2/T3/T5 are rebuilt from the descriptions of the breaks.)
async function stalled(capBytes = 25) {
  const r = await rig(capBytes, 60);
  const A = await r.artifacts.put('a'.repeat(10)); const B = await r.artifacts.put('b'.repeat(10));
  let release; const gate = new Promise((res) => { release = res; });
  const realRemove = r.store.remove; let first = true;
  r.store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && first) { first = false; await gate; } return realRemove(k); };
  await assert.rejects(() => r.artifacts.put('c'.repeat(20)), (e) => e.reason === 'timed-out');
  return { ...r, A, B, release, realRemove };
}

test('review C1: after a timed-out call every write on the store refuses with a named error, reads still work, and a reconcile clears it', async () => {
  const { store, artifacts, manifests, j, A, release, realRemove } = await stalled();
  await assert.rejects(() => artifacts.put('zzz'), (e) => e.reason === 'store-suspect');
  await assert.rejects(() => manifests.write({ schemaVersion: 1 }), (e) => e.reason === 'store-suspect');
  assert.throws(() => j.journal.append('y', {}), (e) => e.reason === 'store-suspect');
  await assert.rejects(() => j.flush(), (e) => e.reason === 'store-suspect');
  assert.ok(Array.isArray(await artifacts.list()), 'list is a read');
  assert.ok((await artifacts.get(A)) === null || typeof (await artifacts.get(A)) === 'string', 'get is a read');
  release(); await sleep(30); store.remove = realRemove;
  const report = await artifacts.reconcileAll();
  assert.ok(report && Array.isArray(report.missing));
  const ok = await artifacts.put('after');
  assert.equal(await artifacts.get(ok), 'after');
});

test('review C2: reconcile refuses while an abandoned call is still in flight, and the late write is then checked, not trusted', async () => {
  const { store, artifacts, A, B, release, realRemove } = await stalled();
  await assert.rejects(() => artifacts.reconcileAll(), (e) => e.reason === 'in-flight');
  await assert.rejects(() => artifacts.put('zzz'), (e) => e.reason === 'store-suspect', 'still suspect');
  release(); await sleep(30); store.remove = realRemove;
  const report = await artifacts.reconcileAll();
  const idx = JSON.parse(await store.get(ARTIFACT_INDEX_KEY));
  for (const sha of Object.keys(idx)) assert.equal(typeof (await store.get(ARTIFACT_PREFIX + sha)), 'string', 'every indexed artifact has its bytes after reconcile');
  assert.ok(!idx[A], 'the artifact whose removal landed late is no longer indexed'); void B; void report;
});

test('review C3: the undo of an abandoned step writes nothing, so the journal never retracts a removal that happened', async () => {
  const { j, A, release, store, realRemove } = await stalled();
  release(); await sleep(40); store.remove = realRemove;
  const bad = j.journal.records().filter((r) => r.type === 'artifact-evict-failed');
  assert.deepEqual(bad, [], `no retraction was written (A=${A.slice(0, 6)} was removed)`);
});

test('review C4: a put of a sha that is indexed but whose bytes are gone writes them again, or refuses', async () => {
  const { store, artifacts } = await rig();
  const A = await artifacts.put('aaaaa');
  await store.remove(ARTIFACT_PREFIX + A);
  assert.equal(await artifacts.put('aaaaa'), A);
  assert.equal(await artifacts.get(A), 'aaaaa', 'put said stored, and it is');
  await store.remove(ARTIFACT_PREFIX + A);
  const realSet = store.set; store.set = async (k, v) => { if (k === ARTIFACT_PREFIX + A) return; return realSet(k, v); };
  await assert.rejects(() => artifacts.put('aaaaa'), (e) => e.reason === 'write-not-verified');
});

// ---- mutants that SURVIVED the suspect-store change, and the tests that kill them ----
async function rigTimeouts(capBytes, journalMs, stepMs) {
  const store = memoryKeyStore();
  const j = await openStoredJournal({ store, hash, stepTimeoutMs: journalMs });
  const artifacts = openArtifacts({ store, hash, journal: j.journal, flush: j.flush, capBytes, stepTimeoutMs: stepMs });
  return { store, j, artifacts };
}

test('survivor C-a: a journal write that times out makes the store suspect, so even a put that needs no eviction refuses', async () => {
  const { store, j, artifacts } = await rigTimeouts(100, 40, 400);
  j.journal.append('run-created', {});
  const realSet = store.set; store.set = (k, v) => (k === JOURNAL_KEY ? hang() : realSet(k, v));
  await assert.rejects(() => j.flush(), (e) => e.reason === 'write-failed');
  store.set = realSet;
  await assert.rejects(() => artifacts.put('x'), (e) => e.reason === 'store-suspect');
});

test('survivor C-b: a put whose journal write times out mid-step writes nothing in its undo (no removal, no index restore, no retraction)', async () => {
  const { store, j, artifacts } = await rigTimeouts(25, 40, 400);
  const A = await artifacts.put('a'.repeat(10)); await artifacts.put('b'.repeat(10));
  let release; const gate = new Promise((r) => { release = r; });
  const realSet = store.set; store.set = (k, v) => (k === JOURNAL_KEY ? gate.then(() => realSet(k, v)) : realSet(k, v));
  await assert.rejects(() => artifacts.put('c'.repeat(20)));
  store.set = realSet;
  assert.equal(await store.get(ARTIFACT_PREFIX + hash('c'.repeat(20))), 'c'.repeat(20), 'the undo did not remove the new bytes: it does not know what landed');
  assert.equal(await artifacts.get(A), 'a'.repeat(10));
  assert.equal(j.journal.records().filter((r) => r.type === 'artifact-evict-failed').length, 0);
  await assert.rejects(() => artifacts.reconcileAll(), (e) => e.reason === 'in-flight');
  release(); await sleep(20);
  const report = await artifacts.reconcileAll();
  const idx = JSON.parse(await store.get(ARTIFACT_INDEX_KEY));
  for (const sha of Object.keys(idx)) assert.equal(typeof (await store.get(ARTIFACT_PREFIX + sha)), 'string');
  assert.deepEqual(report.missing, []);
});

test('survivor C-c: a retraction is written only for an eviction that did not stay (removed and not put back keeps its "evicted")', async () => {
  const { store, artifacts, j } = await rig(25);
  const A = await artifacts.put('a'.repeat(10)); const B = await artifacts.put('b'.repeat(10));
  const realSet = store.set; const realRemove = store.remove; let removals = 0;
  store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && k !== ARTIFACT_PREFIX + hash('c'.repeat(20))) { removals += 1; if (removals === 2) throw new Error('x'); } return realRemove(k); };
  store.set = async (k, v) => { if (k === ARTIFACT_PREFIX + A) throw new Error('cannot put A back'); return realSet(k, v); };
  await assert.rejects(() => artifacts.put('c'.repeat(20)));
  store.set = realSet; store.remove = realRemove;
  const retracted = j.journal.records().filter((r) => r.type === 'artifact-evict-failed').map((r) => r.data.sha256);
  assert.deepEqual(retracted, [B], 'only B, whose removal did not happen; A is really gone and stays "evicted"');
  assert.equal(await artifacts.get(A), null);
});

test('survivor C-d: reconcile adopts valid bytes the index lost, drops and reports entries whose bytes are missing or changed', async () => {
  const { store, artifacts } = await rig(100);
  const M = await artifacts.put('missing'); const X = await artifacts.put('altered'); await artifacts.put('kept');
  await store.remove(ARTIFACT_PREFIX + M);
  await store.set(ARTIFACT_PREFIX + X, 'tampered');
  const orphan = hash('orphan'); await store.set(ARTIFACT_PREFIX + orphan, 'orphan');
  const report = await artifacts.reconcileAll();
  assert.deepEqual([report.missing, report.altered, report.adopted], [[M], [X], [orphan]]);
  const idx = JSON.parse(await store.get(ARTIFACT_INDEX_KEY));
  assert.ok(idx[orphan] && !idx[M] && !idx[X]);
  assert.equal(await store.get(ARTIFACT_PREFIX + X), 'tampered', 'nothing is deleted by reconcile');
});

// ---- found by running the reviewer's own probe t.mjs (T3) against 35aa742: the undo restored an index that listed a lost victim ----
test('probe T3: when a victim cannot be put back, the index no longer lists it (list and get agree), and a re-put stores it again', async () => {
  const { store, artifacts } = await rig(25);
  const A = await artifacts.put('a'.repeat(10)); const B = await artifacts.put('b'.repeat(10));
  const realSet = store.set; const realRemove = store.remove; let removals = 0;
  store.remove = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && k !== ARTIFACT_PREFIX + hash('e'.repeat(24))) { removals += 1; if (removals === 2) throw new Error('rm2'); } return realRemove(k); };
  store.set = async (k, v) => { if (k === ARTIFACT_PREFIX + A) throw new Error('restore dies'); return realSet(k, v); };
  await assert.rejects(() => artifacts.put('e'.repeat(24)));
  store.set = realSet; store.remove = realRemove;
  assert.equal(await artifacts.get(A), null, 'A is really gone');
  assert.ok(!(await artifacts.list()).includes(A), 'and the index does not claim it');
  assert.ok((await artifacts.list()).includes(B));
  assert.equal(await artifacts.put('a'.repeat(10)), A);
  assert.equal(await artifacts.get(A), 'a'.repeat(10));
});


// ---- fourth review: the state belongs to the data, reconcile always has an exit it can finish, pins are durable, rewrite is a write ----
test('review D1: a second store object over the same database is suspect too (state is keyed on the database name)', async () => {
  const { store, artifacts, j } = await rig(100, 60);
  await artifacts.put('aaaaa');
  const realSet = store.set; let stall = true;
  store.set = async (k, v) => { if (stall && k === ARTIFACT_INDEX_KEY) { stall = false; await sleep(300); } return realSet(k, v); };
  await assert.rejects(() => artifacts.put('bbbbb'), (e) => e.reason === 'timed-out');
  const second = { ...store, set: realSet };
  await j.close();
  const j2 = await openStoredJournal({ store: second, hash, stepTimeoutMs: 60 });
  const a2 = openArtifacts({ store: second, hash, journal: j2.journal, flush: j2.flush, capBytes: 100, stepTimeoutMs: 60 });
  await assert.rejects(() => a2.put('ccccc'), (e) => e.reason === 'store-suspect');
  assert.equal(a2.suspect(), true);
  await sleep(350);
  await a2.reconcileAll();
  assert.equal(typeof (await a2.put('ccccc')), 'string');
});

test('review D1b: a store with no name is refused, because nothing could tie two objects over the same data together', async () => {
  const anon = { ...memoryKeyStore(), name: undefined };
  await assert.rejects(() => openStoredJournal({ store: anon, hash }), (e) => e.reason === 'store-unnamed');
});

async function suspectWith(prepare) {
  const r = await rig(1000, 60);
  await prepare(r);
  const realSet = r.store.set; let stall = true;
  r.store.set = async (k, v) => { if (stall && k === ARTIFACT_INDEX_KEY) { stall = false; await sleep(150); } return realSet(k, v); };
  await assert.rejects(() => r.artifacts.put('stalled'), (e) => e.reason === 'timed-out');
  await sleep(200); r.store.set = realSet;
  return r;
}

test('review D2a: when the index itself is the damaged thing, reconcile rebuilds it from the bytes, and pins come back from the journal', async () => {
  const r = await suspectWith(async ({ artifacts }) => { r0 = await artifacts.put('pinned one', { pin: true }); await artifacts.put('plain'); });
  await r.store.set(ARTIFACT_INDEX_KEY, '{"truncated');
  const rep = await r.artifacts.reconcileAll();
  const idx = JSON.parse(await r.store.get(ARTIFACT_INDEX_KEY));
  assert.equal(idx[hash('pinned one')].pinned, true, 'pin restored from the journal');
  assert.equal(idx[hash('plain')].pinned, false);
  assert.ok(rep.rebuilt === true);
  assert.equal(typeof (await r.artifacts.put('after')), 'string');
});
let r0;

test('review D2b: reconcile is paged and resumable: a store too big for one deadline finishes across calls', async () => {
  const store = memoryKeyStore();
  for (let i = 0; i < 120; i += 1) { const x = `x${i}`; await store.set(ARTIFACT_PREFIX + hash(x), x); }
  const idx = {}; for (let i = 0; i < 120; i += 1) { const x = `x${i}`; idx[hash(x)] = { bytes: x.length, n: i + 1, pinned: false }; }
  await store.set(ARTIFACT_INDEX_KEY, JSON.stringify(idx));
  const j = await openStoredJournal({ store, hash, stepTimeoutMs: 100 });
  j.journal.append('run-created', {}); await j.flush();
  const artifacts = openArtifacts({ store, hash, journal: j.journal, flush: j.flush, capBytes: 1e9, stepTimeoutMs: 100 });
  const realSet = store.set; let stall = true;
  store.set = async (k, v) => { if (stall && k === ARTIFACT_INDEX_KEY) { stall = false; await sleep(120); } return realSet(k, v); };
  await artifacts.put('new').catch(() => 0); await sleep(150); store.set = realSet;
  const realGet = store.get; store.get = async (k) => { await sleep(2); return realGet(k); };
  const t0 = Date.now(); let calls = 0; let rep;
  do { rep = await artifacts.reconcile({ pageSize: 20 }); calls += 1; } while (!rep.done && calls < 50);
  store.get = realGet;
  assert.equal(rep.done, true); assert.ok(calls > 3, `took ${calls} calls`); assert.ok(Date.now() - t0 > 100, 'longer than one deadline in total');
  assert.equal(artifacts.suspect(), false);
});

test('review D2b2: a page that times out keeps its progress, and the next call resumes instead of starting over', async () => {
  const r = await suspectWith(async ({ artifacts }) => { for (let i = 0; i < 30; i += 1) await artifacts.put(`item ${i}`); });
  const realGet = r.store.get; let n = 0;
  r.store.get = async (k) => { if (k.startsWith(ARTIFACT_PREFIX)) { n += 1; await sleep(8); } return realGet(k); };
  const first = await r.artifacts.reconcile({ pageSize: 1000 }).then((x) => x, (e) => ({ err: e.reason }));
  assert.equal(first.err, 'timed-out');
  const before = n; n = 0;
  const second = await r.artifacts.reconcileAll({ pageSize: 5 });
  r.store.get = realGet;
  assert.equal(second.done, true);
  assert.ok(n < 31, `resumed: ${n} reads for the rest, a restart would take 31 (${before} before)`);
});

test('review D3: opening the journal on a suspect store does not repair a torn tail (the repair is a write)', async () => {
  const { store, artifacts, j } = await rig(100, 60);
  const realSet = store.set; let stall = true;
  store.set = async (k, v) => { if (stall && k === ARTIFACT_INDEX_KEY) { stall = false; await sleep(150); } return realSet(k, v); };
  await assert.rejects(() => artifacts.put('x'), (e) => e.reason === 'timed-out');
  await j.close(); await sleep(200); store.set = realSet;
  const torn = (await store.get(JOURNAL_KEY)) + '\n{"seq":2,"type":"torn';
  await store.set(JOURNAL_KEY, torn);
  const writes = []; store.set = async (k, v) => { writes.push(k); return realSet(k, v); };
  await assert.rejects(() => openStoredJournal({ store, hash }), (e) => e.reason === 'store-suspect');
  assert.deepEqual(writes, []);
  assert.equal(await store.get(JOURNAL_KEY), torn);
});

test('review D4: pins and unpins are journalled once, retracted when the put fails, and a rebuild reports adopted bytes as unpinned', async () => {
  const { store, artifacts, j } = await rig(100);
  const P = await artifacts.put('keep me', { pin: true });
  await artifacts.put('keep me', { pin: true });
  const types = () => j.journal.records().filter((r) => r.type.startsWith('artifact-pin') || r.type.startsWith('artifact-unpin')).map((r) => r.type);
  assert.deepEqual(types(), ['artifact-pinned']);
  await artifacts.unpin(P);
  assert.deepEqual(types(), ['artifact-pinned', 'artifact-unpinned']);
  const Q = await artifacts.put('and me', { pin: true });
  const orphan = hash('orphan'); await store.set(ARTIFACT_PREFIX + orphan, 'orphan');
  await store.set(ARTIFACT_INDEX_KEY, 'garbage');
  const rep = await artifacts.reconcileAll();
  const idx = JSON.parse(await store.get(ARTIFACT_INDEX_KEY));
  assert.equal(idx[Q].pinned, true); assert.equal(idx[P].pinned, false); assert.equal(idx[orphan].pinned, false);
  assert.deepEqual(rep.adoptedUnpinned, [orphan]);
});

test('review D4b: a put that fails after journalling its pin retracts the pin', async () => {
  const { store, artifacts, j } = await rig(100);
  const realSet = store.set; store.set = async (k, v) => { if (k === ARTIFACT_INDEX_KEY) throw new Error('x'); return realSet(k, v); };
  await assert.rejects(() => artifacts.put('doomed', { pin: true }));
  store.set = realSet;
  const t = j.journal.records().map((r) => r.type).filter((x) => x.includes('pin'));
  assert.deepEqual(t, ['artifact-pinned', 'artifact-unpinned']);
});

// ---- survivor of the fourth round: a reconcile page that timed out must not advance the shared progress when its read lands late ----
test('survivor D-a: a reconcile page cut off by its deadline cannot move the progress of the page that follows it', async () => {
  const r = await suspectWith(async ({ artifacts }) => { for (const x of ['one', 'two']) await artifacts.put(x); });
  const shas = Object.keys(JSON.parse(await r.store.get(ARTIFACT_INDEX_KEY))).sort();
  assert.equal(shas.length, 3, 'two puts and the late-landing stalled put');
  let release; const gate = new Promise((res) => { release = res; });
  const realGet = r.store.get; let first = true;
  r.store.get = async (k) => { if (k.startsWith(ARTIFACT_PREFIX) && first) { first = false; await gate; } return realGet(k); };
  await assert.rejects(() => r.artifacts.reconcile({ pageSize: 10 }), (e) => e.reason === 'timed-out');
  const page = await r.artifacts.reconcile({ pageSize: 1 });
  assert.equal(page.done, false);
  release(); await sleep(30);
  r.store.get = realGet;
  await r.artifacts.reconcileAll({ pageSize: 10 });
  const after = Object.keys(JSON.parse(await r.store.get(ARTIFACT_INDEX_KEY))).sort();
  assert.deepEqual(after, shas, 'no artifact skipped');
});
