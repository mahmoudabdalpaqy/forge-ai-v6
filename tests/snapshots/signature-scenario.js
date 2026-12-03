// The scenario both the node test and the Chrome probe run: one real store on the given adapter, each write path in turn,
// the signature read before and after. Returns rows {name, moved}. It decides nothing; the callers assert.
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { takeSignature, sameSignature } from '../../packages/snapshots/signature.js';

export async function runScenario(db, sha256) {
  const rows = [];
  const sig = () => takeSignature(db, sha256);
  const step = async (name, fn) => { const a = await sig(); await fn(); const b = await sig(); rows.push({ name, moved: !sameSignature(a, b), before: a, after: b }); };
  const files = { 'a.js': 'one', 'b.js': 'two' };
  const s = createSnapshotStore({ db, sha256 });
  await step('capture', () => s.capture({ stepId: 'st1', files }));
  await step('recordStep', () => s.recordStep({ stepId: 'st1', written: [{ path: 'a.js', content: 'ONE' }], deleted: [], created: [] }));
  await step('recordStep again with a different declaration', () => s.recordStep({ stepId: 'st1', written: [{ path: 'a.js', content: 'ONE' }], deleted: ['b.js'], created: [] }));
  await step('restore', () => s.restore({ stepId: 'st1', scope: 'files', files: { 'a.js': 'ONE', 'b.js': 'two' } }));
  await step('undo', () => s.restore({ stepId: 'before-restore:st1', scope: 'files', files: { 'a.js': 'one', 'b.js': 'two' } }));
  // Eviction at the cap: a second store with a tiny total cap, so every new step evicts the oldest and the count stays equal.
  const tiny = createSnapshotStore({ db, sha256, limits: { totalBytes: 12 } });
  await tiny.capture({ stepId: 'ev1', files: { 'c.js': 'cccccc' } });
  await tiny.capture({ stepId: 'ev2', files: { 'c.js': 'dddddd' } });
  await step('eviction at the cap (one in, one out)', () => tiny.capture({ stepId: 'ev3', files: { 'c.js': 'eeeeee' } }));
  return rows;
}
