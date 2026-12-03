// A move with too little space must stop with its sentence and leave the old store saving. Real quota pressure cannot be
// induced in a browser probe (Chromium 157 ignores Storage.overrideQuotaForOrigin - the estimate quota is unchanged - and an
// IDB write after the call hangs instead of refusing), so the pressure here is the next honest thing: the fold's real engine
// and launcher, over a target whose store refuses with a genuine QuotaExceededError the moment it is over budget - the same
// shape IndexedDB throws, which the storage-quota suite already uses for the V5 image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createFoldLauncher } from '../../packages/persistence/fold-launcher.js';
import { memoryTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';

const hash = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const fixture = () => ({ blobs: [], snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1, order: 1, entries: [], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }], journal: [], meta: [{ id: 'usage', bytes: 0, order: 1 }] });
const adapter = () => ({ puts: [], closed: false, async get() { return null; }, async put(t, k) { this.puts.push([t, k]); }, async del() {}, async all() { return []; }, close() { this.closed = true; } });

/** The memory target, plus a byte budget: a put that would cross it fails the transaction with QuotaExceededError. */
function budgetTarget(inner, budget) {
  let bytes = 0;
  const count = (store, row) => { try { return JSON.stringify(row).length; } catch { return 0; } };
  return {
    ...inner,
    async transaction(work) {
      return inner.transaction(async (tx) => work({
        get: (s, k) => tx.get(s, k),
        delete: (s, k) => tx.delete(s, k),
        put: async (s, row) => {
          const add = count(s, row);
          if (bytes + add > budget) throw new DOMException('quota exceeded in the fake store', 'QuotaExceededError');
          bytes += add;
          return tx.put(s, row);
        },
      }));
    },
  };
}

test('quota: a move with too little space stops with its sentence, and the old store keeps saving', async () => {
  const plain = memoryTarget();
  await plain.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const target = budgetTarget(plain, 5120); // the migration row fits; the copy, backup and manifest do not
  const source = memorySource(fixture());
  const old = adapter();
  let t = 10000;
  const launcher = createFoldLauncher({
    source, target, hash, now: () => ++t, lang: 'en', keyStore: 'ok', initial: old,
    canWrite: () => true, lockMechanism: 'navigator.locks', isSealed: async () => source.isSealed(),
    reopenOld: async () => { old.closed = false; return old; }, buildNew: async () => adapter(),
    cutover: async () => {}, uncutover: async () => {}, clearHint: async () => {},
  });

  const out = await launcher.act('start');
  assert.equal(out.ok, false, 'the move must STOP, not half-claim');
  assert.equal(typeof out.sentence, 'string'); assert.ok(out.sentence.length > 10, 'the stop is SAID in words');
  assert.equal(launcher.store(), 'old', 'the window still holds - and uses - the old store');
  assert.equal(await source.isSealed(), false, 'the stopped move did not seal the old store');

  // The old store keeps saving: a write through the app's own path (the switch's db) lands in the old adapter.
  await launcher.db.put('meta', { id: 'after-quota', bytes: 1, order: 2 });
  assert.deepEqual(old.puts, [['meta', { id: 'after-quota', bytes: 1, order: 2 }]], 'the step after the stopped move is saved where the steps still live');

  // And the view never claims the new place: no state 7, and a way forward is offered or said.
  const v = await launcher.view();
  assert.notEqual(v.state, 7, JSON.stringify(v));
  assert.ok(v.sentence.trim().length > 10, 'a sentence always');
});
