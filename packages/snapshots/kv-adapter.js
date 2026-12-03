// The step store's database interface (get/put/del/all over blobs, snapshots, journal, meta) over the key-store fold target, so the
// step writer can write where the fold moved the history. Rows are mapped with the fold's own mapRecord, so what the fold copied and
// what the writer writes are the same shape. Nothing here is wired to the app yet.
//   - D5: every write asks `canWrite()` first; a missing or false answer refuses with code 'read-only' (fail closed).
//   - D6: the FIRST new step row written after the move also writes the row `steps:first-after-move`, in the SAME target transaction,
//     so the marker exists if and only if a step row was really saved. Blobs are written before the row (one transaction each), so a
//     kill leaves orphan blobs at worst, never a row without its blobs and never a marker without a row.
import { mapRecord, STEPS_MARKER_KEY, canonicalJson } from '../persistence/snapshot-fold.js';

const PREFIX = 'snapshot:';
const readOnly = () => Object.assign(new Error('the step store is read-only in this window'), { code: 'read-only' });

export function keyStoreStepAdapter(input) {
  const { target, hash } = input;
  const now = typeof input.now === 'function' ? input.now : () => Date.now();
  const canWrite = typeof input.canWrite === 'function' ? input.canWrite : () => false;
  if (!target || typeof hash !== 'function') throw new Error('keyStoreStepAdapter needs a target and a hash');
  const guard = () => { if (canWrite() !== true) throw readOnly(); };
  const unmap = {
    blobs: (r) => ({ id: r.key.slice(PREFIX.length), sha256: r.sha256, text: r.text, bytes: r.size }),
    snapshots: (r) => { const rec = JSON.parse(r.files); rec.entries = (rec.entries || []).map((e) => { const c = { ...e }; delete c.blobKey; return c; }); return rec; },
    journal: (r) => JSON.parse(r.record),
    meta: (r) => ({ id: r.key.slice(PREFIX.length), ...JSON.parse(r.value) }),
  };
  const table = { blobs: 'artifacts', snapshots: 'snapshots', journal: 'restoreLog', meta: 'meta' };
  const pkOf = (store, key) => (store === 'blobs' || store === 'meta' ? PREFIX + key : key);
  const mine = (store, row) => (store === 'blobs' || store === 'meta' ? typeof row.key === 'string' && row.key.startsWith(PREFIX) : true);
  return {
    async get(store, key) { const r = await target.get(table[store], pkOf(store, key)); return r && mine(store, r) ? unmap[store](r) : null; },
    async all(store) { return (await target.all(table[store])).filter((r) => mine(store, r)).map(unmap[store]); },
    async put(store, rec) {
      guard();
      const m = mapRecord(hash, store, rec);
      await target.transaction(async (tx) => {
        const isNewStep = store === 'snapshots' && rec.kind === 'step' && !(await tx.get('snapshots', m.pk));
        await tx.put(m.table, m.row);
        if (isNewStep && !(await tx.get('meta', STEPS_MARKER_KEY))) {
          await tx.put('meta', { key: STEPS_MARKER_KEY, value: canonicalJson({ stepId: rec.id, at: now() }) });
        }
      });
      return rec.id;
    },
    async del(store, key) { guard(); await target.transaction((tx) => tx.delete(table[store], pkOf(store, key))); },
    close() {},
  };
}
