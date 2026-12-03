// P7 post-10, idea 3, slice 1: the per-step snapshot store, against an in-memory database that can be made to fail a write the
// way a browser fails one when the quota is gone. The double is a stand-in for IndexedDB, not a model of it: it stores what it is
// given, and its failure mode is the one that matters here - a write that throws.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotStore, LIMITS, bytesOf } from '../../packages/snapshots/store.js';
import { sha256 as sha256Of } from '../../packages/planning-ui/sha256.js';

/** The database interface the store needs, with a switch for a refused write. */
function memoryDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() };
  const state = { failPuts: 0, puts: 0 };
  return {
    data,
    state,
    async get(store, key) { return data[store].has(key) ? JSON.parse(JSON.stringify(data[store].get(key))) : null; },
    async put(store, value) {
      state.puts += 1;
      if (state.failPuts > 0) { state.failPuts -= 1; throw Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' }); }
      data[store].set(value.id, JSON.parse(JSON.stringify(value)));
      return value.id;
    },
    async del(store, key) { data[store].delete(key); },
    async all(store) { return [...data[store].values()].map((v) => JSON.parse(JSON.stringify(v))); },
  };
}

const store = (over) => createSnapshotStore({ db: memoryDb(), now: (() => { let t = 1000; return () => (t += 1); })(), ...(over || {}) });

test('snapshots: two steps that touch the same file store one copy of its content', async () => {
  const db = memoryDb();
  const s = createSnapshotStore({ db });
  const files = { 'app.js': 'let a = 1;', 'index.html': '<html></html>' };
  await s.capture({ stepId: 'step-1', files });
  await s.capture({ stepId: 'step-2', files });
  // One blob per distinct content, not one per entry: two snapshots of two files share them all.
  assert.equal(db.data.blobs.size, 2, [...db.data.blobs.keys()].join(','));
  // And two DIFFERENT paths with the same content cost one copy too: the key is the content, not the path.
  const shared = createSnapshotStore({ db });
  await shared.capture({ stepId: 'step-3', files: { 'a.js': 'same text', 'b.js': 'same text' } });
  assert.equal(db.data.blobs.size, 3, 'one copy for the shared content, not one per path');
  const list = await s.list();
  assert.equal(list.length, 3);
  assert.deepEqual(list.map((x) => x.stepId), ['step-1', 'step-2', 'step-3']);
});

test('snapshots: a file over the per-file cap is recorded as not-captured, never partially stored', async () => {
  const s = store({ limits: { fileBytes: 10 } });
  const out = await s.capture({ stepId: 's1', files: { 'big.js': 'x'.repeat(11), 'ok.js': 'y' } });
  const big = out.entries.find((e) => e.path === 'big.js');
  assert.equal(big.status, 'not-captured');
  assert.equal(big.reason, 'file-too-large');
  assert.equal(big.sha256, null, 'no hash means no copy to restore from');
  assert.equal(out.status, 'incomplete');
  assert.equal(out.entries.find((e) => e.path === 'ok.js').status, 'captured');
});

test('snapshots: filling the store produces a recorded incomplete capture, never a throw', async () => {
  const db = memoryDb();
  const s = createSnapshotStore({ db, limits: { snapshotBytes: 20 } });
  const out = await s.capture({ stepId: 's1', files: { 'a.js': 'x'.repeat(12), 'b.js': 'y'.repeat(12) } });
  assert.equal(out.status, 'incomplete');
  assert.equal(out.entries.find((e) => e.path === 'a.js').status, 'captured');
  assert.equal(out.entries.find((e) => e.path === 'b.js').reason, 'snapshot-cap');

  // And a refused write (the browser's quota) is the same shape, not an exception.
  const db2 = memoryDb();
  db2.state.failPuts = 1;
  const s2 = createSnapshotStore({ db: db2 });
  const quota = await s2.capture({ stepId: 's2', files: { 'a.js': 'aaa', 'b.js': 'bbb' } });
  assert.equal(quota.status, 'incomplete');
  assert.equal(quota.entries.some((e) => e.reason === 'quota'), true);
});

test('snapshots: restore files returns the touched paths and leaves the untouched ones alone', async () => {
  const s = store();
  const files = { 'app.js': 'v1', 'other.js': 'keep me' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'app.js', content: 'v2' }] });
  files['app.js'] = 'v2';
  files['other.js'] = 'edited by someone else entirely';
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.deepEqual([...out.restored], ['app.js']);
  assert.equal(files['app.js'], 'v1');
  assert.equal(files['other.js'], 'edited by someone else entirely', 'a path the step never wrote is not touched');
});

test('snapshots: restore refuses a file that changed after the snapshot and restores the rest', async () => {
  const s = store();
  const files = { 'a.js': 'v1', 'b.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }, { path: 'b.js', content: 'v2' }] });
  files['a.js'] = 'v2';
  files['b.js'] = 'the user edited this after the step';
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.deepEqual([...out.restored], ['a.js']);
  assert.deepEqual(out.refused.map((r) => [r.path, r.why]), [['b.js', 'changed']]);
  assert.equal(files['b.js'], 'the user edited this after the step', 'the user edit is never overwritten');
});

test('snapshots: a file deleted after the snapshot is refused and reported, not recreated', async () => {
  const s = store();
  const files = { 'a.js': 'v1', 'gone.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }] });
  files['a.js'] = 'v2';
  delete files['gone.js'];
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(files['gone.js'], undefined, 'not brought back');
  assert.deepEqual(out.refused.map((r) => [r.path, r.why]), [['gone.js', 'deleted']]);
});

test('snapshots: a file the step wrote and the user then deleted is not recreated either', async () => {
  // The file IS a target of the step, so the deleted-path rule is the only thing standing between the user's deletion and a
  // file reappearing: a restore must report it, not put it back.
  const s = store();
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }] });
  delete files['a.js'];
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(files['a.js'], undefined, 'the user deleted it; the restore does not argue');
  assert.deepEqual(out.refused.map((r) => [r.path, r.why]), [['a.js', 'deleted']]);
});

test('snapshots: a deletion that is part of the restored step IS recreated', async () => {
  const s = store();
  const files = { 'a.js': 'v1', 'gone.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [], deleted: ['gone.js'] });
  delete files['gone.js'];
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.deepEqual([...out.restored], ['gone.js']);
  assert.equal(files['gone.js'], 'v1');
});

test('snapshots: restore conversation cuts at the recorded boundary and keeps the user own messages', async () => {
  const s = store();
  const hist = [
    { id: 'm1', role: 'user', content: 'build a page' },
    { id: 'm2', role: 'assistant', content: 'done' },
  ];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm2' } });
  hist.push({ id: 'm3', role: 'assistant', content: 'step output one' });
  hist.push({ id: 'm4', role: 'user', content: 'and make it blue' });
  hist.push({ id: 'm5', role: 'assistant', content: 'step output two' });
  const snaps = [];
  const out = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(out.ok, true);
  assert.deepEqual(hist.map((m) => m.id), ['m1', 'm2', 'm4'], 'the cut is exact and the user message survives');
  assert.equal(out.dropped.count, 2);
  assert.deepEqual([...out.dropped.ids], ['m3', 'm5']);
});

test('snapshots: a conversation restore leaves forge.hist and forge.snaps consistent, records what it dropped, and V5 undo still works after it', async () => {
  const s = store();
  const hist = [{ id: 'm1', role: 'user', content: 'x' }, { id: 'm2', role: 'assistant', content: 'y' }];
  const snaps = [{ 'old.js': 'before the previous build' }];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm2' } });
  hist.push({ id: 'm3', role: 'assistant', content: 'step output' });
  const out = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(out.ok, true);
  // V5's own undo stack got a copy of the state the restore left behind: popping it restores what the restore produced.
  assert.equal(snaps.length, 2);
  assert.deepEqual(snaps[snaps.length - 1].map((m) => m.id), ['m1', 'm2']);
  const popped = snaps.pop();
  assert.deepEqual(popped.map((m) => m.id), ['m1', 'm2'], 'the top of the undo stack is the restored transcript');
  const journal = await s.journal();
  assert.equal(journal.length, 1);
  assert.equal(journal[0].scope, 'conversation');
  assert.equal(journal[0].dropped.count, 1);
});

test('snapshots: restore both is one journaled action, and a restore is itself undoable', async () => {
  const s = store();
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files, boundary: { messageId: 'm1' } });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }] });
  files['a.js'] = 'v2';
  const hist = [{ id: 'm1', role: 'user', content: 'x' }, { id: 'm2', role: 'assistant', content: 'y' }];
  const snaps = [];
  const out = await s.restore({ stepId: 'st', scope: 'both', files, conversation: { hist, snaps } });
  assert.equal(out.ok, true);
  assert.equal(files['a.js'], 'v1');
  assert.deepEqual(hist.map((m) => m.id), ['m1']);
  assert.equal(out.before, 'before-restore:st:1');
  const before = await s.get('before-restore:st:1');
  assert.ok(before, 'the state the restore replaced was captured');
  // The copy holds the state the restore REPLACED (v2), not the state it produced: a copy taken after the change would make the
  // restore impossible to undo.
  assert.equal(before.entries.find((e) => e.path === 'a.js').sha256, sha256Of('v2'));
  // And restoring it puts the replaced content back.
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'files', files });
  assert.equal(back.ok, true);
  assert.equal(files['a.js'], 'v2', 'the restore is undone by restoring the copy it took first');
});

test('snapshots: a file the step created is reported as created, not as an incomplete copy, and left alone', async () => {
  const s = store();
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }, { path: 'new.js', content: 'brand new' }] });
  files['a.js'] = 'v2';
  files['new.js'] = 'brand new';
  const snap = await s.get('st');
  assert.equal(snap.status, 'complete', 'the copy is complete; nothing about it is missing');
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.deepEqual(out.refused.find((r) => r.path === 'new.js'), { path: 'new.js', why: 'created' });
  assert.equal(files['new.js'], 'brand new', 'a file the step created is not deleted behind the user');
  assert.equal(files['a.js'], 'v1');
});

test('snapshots: a file the step created and the user then edited is refused, not deleted', async () => {
  // The same class of harm as overwriting an edit: the restore must not delete the user's work because the step once made a file
  // at that path.
  const s = store();
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }, { path: 'new.js', content: 'brand new' }], created: ['new.js'] });
  files['a.js'] = 'v2';
  files['new.js'] = 'the user edited this afterwards';
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(files['new.js'], 'the user edited this afterwards', 'their edit is not deleted');
  assert.deepEqual(out.refused.find((r) => r.path === 'new.js'), { path: 'new.js', why: 'changed' });
  assert.deepEqual([...out.removed], []);
});

test('snapshots: a file the step deleted and the user re-created is refused, not overwritten', async () => {
  const s = store();
  const files = { 'a.js': 'v1', 'gone.js': 'g1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }], deleted: ['gone.js'] });
  files['a.js'] = 'v2';
  delete files['gone.js'];
  files['gone.js'] = 'the user re-created this after the step';
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(files['gone.js'], 'the user re-created this after the step');
  assert.deepEqual(out.refused.find((r) => r.path === 'gone.js'), { path: 'gone.js', why: 'changed' });
});

test('snapshots: a file the step CREATED and declared is removed by a restore, and the undo puts it back', async () => {
  const s = store();
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v1' }, { path: 'new.js', content: 'brand new' }], created: ['new.js'] });
  files['new.js'] = 'brand new';
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.deepEqual([...out.removed], ['new.js']);
  assert.equal('new.js' in files, false);
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'files', files });
  assert.equal(back.ok, true);
  assert.equal(files['new.js'], 'brand new', 'undoing the removal brings the file back');
});

test('snapshots: undoing a conversation restore puts the dropped messages back in their places, in order', async () => {
  const s = store();
  const hist = [
    { id: 'm1', role: 'user', content: 'build a page' },
    { id: 'm2', role: 'assistant', content: 'done' },
  ];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm2' } });
  hist.push({ id: 'm3', role: 'assistant', content: 'step output one' });
  hist.push({ id: 'm4', role: 'user', content: 'and make it blue' });
  hist.push({ id: 'm5', role: 'assistant', content: 'step output two' });
  const snaps = [];
  const cut = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.deepEqual(hist.map((m) => m.id), ['m1', 'm2', 'm4']);
  assert.equal(cut.returned.count, 0, 'nothing came back: that restore only cut');
  // The copy taken first holds the messages the restore removed, each with the position it held in the transcript.
  const before = await s.get('before-restore:st:1');
  assert.deepEqual(before.conversation.messages.map((x) => [x.at, x.message.id]), [[2, 'm3'], [4, 'm5']]);
  // Undoing it puts them back where they were: the transcript is exactly what it was before the restore, in order.
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(back.ok, true);
  assert.deepEqual(hist.map((m) => m.id), ['m1', 'm2', 'm3', 'm4', 'm5'], 'the ids come back in their original order');
  assert.equal(back.returned.count, 2);
  assert.deepEqual([...back.returned.ids], ['m3', 'm5']);
  // And the journal says what the undo put back, like every other restore.
  const journal = await s.journal();
  assert.deepEqual(journal[journal.length - 1].returned, { count: 2, ids: ['m3', 'm5'] });
});

test('snapshots: an undo does not add a second copy of a message that is already back in the transcript', async () => {
  // The splice rule, on its own: a copy holding two messages, one of which is already in the transcript where it belongs. The
  // undo puts back only the one that is missing, and says so.
  const s = store();
  await s.capture({
    stepId: 'before-restore:st',
    kind: 'before-restore',
    files: { 'a.js': 'v1' },
    boundary: { messageId: 'm2' },
    conversation: { messages: [{ at: 2, message: { id: 'm4', role: 'user', content: 'mine' } }, { at: 3, message: { id: 'm5', role: 'assistant', content: 'output' } }] },
  });
  const hist = [
    { id: 'm1', role: 'user', content: 'x' },
    { id: 'm2', role: 'assistant', content: 'y' },
    { id: 'm4', role: 'user', content: 'mine' },
    { id: 'm5', role: 'assistant', content: 'output' },
  ];
  const snaps = [];
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(back.ok, true);
  assert.deepEqual(hist.map((m) => m.id), ['m1', 'm2', 'm4', 'm5']);
  assert.equal(hist.filter((m) => m.id === 'm4').length, 1, 'the message that was already there is not duplicated');
  assert.deepEqual([...back.returned.ids], ['m5'], 'only the missing one came back');
  assert.equal(back.returned.count, 1);
});

test('snapshots: an undo puts a message back after the message it followed, not at the index it held', async () => {
  // The index in a copy counts the transcript of its own moment. If the transcript has gained or lost a message since, the
  // index points at the wrong place; the message it followed does not move.
  const s = store();
  const hist = [
    { id: 'm0', role: 'user', content: 'before' },
    { id: 'm1', role: 'assistant', content: 'step begins' },
  ];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  hist.push({ id: 'a1', role: 'assistant', content: 'out 1' });
  hist.push({ id: 'u1', role: 'user', content: 'mine' });
  hist.push({ id: 'a2', role: 'assistant', content: 'out 2' });
  const snaps = [];
  await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'u1']);
  // The user writes again, after the boundary: every index in the copy is now one to the right of where it was.
  hist.splice(2, 0, { id: 'u2', role: 'user', content: 'and this' });
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'u2', 'u1']);
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(back.ok, true);
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'a1', 'u2', 'u1', 'a2'], 'a2 goes back after u1, which is what it followed');
  assert.deepEqual([...back.returned.ids], ['a1', 'a2']);
});

test('snapshots: a message whose neighbour is gone falls back to its recorded position', async () => {
  const s = store();
  await s.capture({
    stepId: 'before-restore:st',
    kind: 'before-restore',
    files: { 'a.js': 'v1' },
    boundary: { messageId: 'm1' },
    conversation: { messages: [{ at: 2, afterId: 'gone', message: { id: 'x1', role: 'assistant', content: 'one' } }] },
  });
  const hist = [
    { id: 'm0', role: 'user', content: 'a' },
    { id: 'm1', role: 'assistant', content: 'b' },
    { id: 'm2', role: 'user', content: 'mine' },
    { id: 'm3', role: 'assistant', content: 'c' },
  ];
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps: [] } });
  assert.equal(back.ok, true);
  // The neighbour is not in the transcript the restore leaves, so the message goes to the position it recorded - not to the end.
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'x1', 'm2']);
  assert.deepEqual([...back.returned.ids], ['x1']);
});

test('snapshots: a before-restore copy with no conversation is refused, never reported as a restore', async () => {
  // Two shapes of the same gap: a copy made by the version before this rule (no `kind`, no `conversation`, only the name), and
  // one that says it is an undo copy but holds nothing. Neither can undo a conversation, and neither may say ok.
  const db = memoryDb();
  const s = createSnapshotStore({ db });
  db.data.snapshots.set('before-restore:st', {
    id: 'before-restore:st', stepId: 'before-restore:st', at: 1, order: 1, entries: [], written: null, deleted: null,
    created: null, boundary: { messageId: 'm1' }, status: 'complete',
  });
  const hist = [{ id: 'm1', role: 'user', content: 'x' }, { id: 'm2', role: 'assistant', content: 'y' }];
  const snaps = [];
  const out = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(out.ok, false, 'a copy that cannot undo anything does not report success');
  assert.deepEqual(out.refused.map((r) => r.why), ['no-conversation']);
  assert.equal(out.returned, null);
  assert.deepEqual(hist.map((m) => m.id), ['m1', 'm2'], 'the transcript is untouched');
  assert.equal(snaps.length, 0, 'and so is V5 undo stack');

  const s2 = store();
  await s2.capture({ stepId: 'undo-marked', kind: 'before-restore', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  const hist2 = [{ id: 'm1', role: 'user', content: 'x' }, { id: 'm2', role: 'assistant', content: 'y' }];
  const out2 = await s2.restore({ stepId: 'undo-marked', scope: 'both', files: { 'a.js': 'v1' }, conversation: { hist: hist2, snaps: [] } });
  assert.equal(out2.ok, false);
  assert.deepEqual(out2.refused.map((r) => r.why), ['no-conversation']);
  assert.deepEqual(hist2.map((m) => m.id), ['m1', 'm2'], 'the copy cannot undo a conversation, so nothing is touched');
});

test('snapshots: three restores of one step each get their own slot, and undoing walks back one at a time', async () => {
  // Each copy's positions and neighbours only mean something inside the one transcript state it was taken from. Merging them
  // into one slot is what made the order impossible to reconstruct; one slot per restore makes every undo exact.
  const s = store();
  const hist = [{ id: 'm0', role: 'user', content: 'before' }, { id: 'm1', role: 'user', content: 'do it' }];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  const snaps = [];
  hist.push({ id: 'm2', role: 'assistant', content: 'attempt 1' });
  hist.push({ id: 'm3', role: 'assistant', content: 'attempt 1 more' });
  const r1 = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(r1.before, 'before-restore:st:1', 'every restore gets its own slot');
  hist.push({ id: 'm4', role: 'assistant', content: 'attempt 2' });
  hist.push({ id: 'm5', role: 'assistant', content: 'attempt 2 more' });
  const r2 = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(r2.before, 'before-restore:st:2');
  hist.push({ id: 'm6', role: 'assistant', content: 'attempt 3' });
  const r3 = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(r3.before, 'before-restore:st:3');
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1']);

  // Undoing targets the latest restore and returns only what that one dropped.
  const u3 = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'm6']);
  assert.deepEqual([...u3.returned.ids], ['m6']);
  // The next undo walks back to the restore before it, in its own order.
  const u2 = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'm4', 'm5']);
  assert.deepEqual([...u2.returned.ids], ['m4', 'm5']);
  const u1 = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'm2', 'm3']);
  assert.deepEqual([...u1.returned.ids], ['m2', 'm3']);
  // Nothing is left to undo: a refusal, never a silent success.
  const none = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(none.ok, false);
  assert.deepEqual(none.refused.map((x) => x.why), ['no-snapshot']);
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'm2', 'm3'], 'the transcript is untouched by the refusal');
});

test('snapshots: undoing the second restore returns only what it dropped, and leaves the first restore alone', async () => {
  const s = store();
  const hist = [{ id: 'm0', role: 'user', content: 'before' }, { id: 'm1', role: 'user', content: 'do it' }];
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  const snaps = [];
  hist.push({ id: 'm2', role: 'assistant', content: 'attempt 1' });
  hist.push({ id: 'm3', role: 'assistant', content: 'attempt 1 more' });
  await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  hist.push({ id: 'm4', role: 'assistant', content: 'attempt 2' });
  hist.push({ id: 'm5', role: 'assistant', content: 'attempt 2 more' });
  await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps } });
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'conversation', conversation: { hist, snaps } });
  assert.equal(back.ok, true);
  assert.deepEqual([...back.returned.ids], ['m4', 'm5'], 'only the second restore own messages');
  assert.deepEqual(hist.map((m) => m.id), ['m0', 'm1', 'm4', 'm5'], 'back to the state just before the second restore');
  assert.equal(hist.some((m) => m.id === 'm2' || m.id === 'm3'), false, 'the first restore messages stay gone');
});

test('snapshots: an undo deletes the copy it consumed and every blob only that copy used', async () => {
  // A blob no surviving snapshot names is invisible to the total, so nothing would ever count it or delete it again: the cap
  // would stop being the real size and the user would only find out when real quota ran out.
  const db = memoryDb();
  const s = createSnapshotStore({ db });
  const files = { 'a.js': 'a'.repeat(4000), 'b.js': 'b'.repeat(4000) };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'A'.repeat(4000) }] });
  files['a.js'] = 'A'.repeat(4000);
  await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(db.data.blobs.size, 3, 'the step copy, plus the content the restore replaced');
  const back = await s.restore({ stepId: 'before-restore:st', scope: 'files', files });
  assert.equal(back.ok, true);
  assert.equal(files['a.js'], 'A'.repeat(4000), 'the undo puts back what the restore replaced');
  const referencedHashes = new Set();
  for (const snap of db.data.snapshots.values()) for (const e of snap.entries || []) if (e.sha256) referencedHashes.add(e.sha256);
  const orphans = [...db.data.blobs.keys()].filter((k) => !referencedHashes.has(k));
  assert.deepEqual(orphans, [], 'no blob is held that no surviving copy uses');
  assert.equal(db.data.blobs.size, 2, 'only the two contents a surviving copy still needs');
  const held = [...referencedHashes].reduce((n, k) => n + (db.data.blobs.get(k) ? db.data.blobs.get(k).bytes : 0), 0);
  const meta = db.data.meta.get('usage');
  assert.equal(meta.bytes, held, 'the counter is what is held now, not what was once written');
});

test('snapshots: a capture whose write throws gives the in-flight flag back, so the next restore is not refused forever', async () => {
  const flag = { v: false };
  const db = memoryDb();
  const s = createSnapshotStore({ db, inflight: { get: () => flag.v, set: (x) => { flag.v = x; } } });
  db.state.failPuts = 1;
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' } });
  assert.equal(flag.v, false, 'the flag is given back even though a write was refused');
  const out = await s.restore({ stepId: 'st', scope: 'files', files: { 'a.js': 'v1' } });
  assert.equal(out.refused.some((r) => r.why === 'in-flight'), false);
});

test('snapshots: a declared creation with no content is refused at record time', async () => {
  // Without the content the step created it with, a restore could not tell the step's file from the user's later edit.
  const s = store();
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' } });
  await assert.rejects(() => s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }], created: ['new.js'] }), /a created path needs the content/);
});

test('snapshots: a written path recorded without its content is refused at record time, not at restore time', async () => {
  const s = store();
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' } });
  await assert.rejects(() => s.recordStep({ stepId: 'st', written: ['a.js'] }), /needs the content of every written path/);
});

test('snapshots: nothing is captured or restored while a step is in flight', async () => {
  let flying = false;
  const s = store({ inflight: { get: () => flying, set: (v) => { flying = v; } } });
  const files = { 'a.js': 'v1' };
  await s.capture({ stepId: 'st', files });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }] });
  files['a.js'] = 'v2';
  flying = true;
  const out = await s.restore({ stepId: 'st', scope: 'files', files });
  assert.equal(out.ok, false);
  assert.deepEqual(out.refused.map((r) => r.why), ['in-flight']);
  assert.equal(files['a.js'], 'v2', 'nothing was touched');
});

test('snapshots: a conversation restore that cannot update both arrays restores neither', async () => {
  const s = store();
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  await s.recordStep({ stepId: 'st', written: [{ path: 'a.js', content: 'v2' }] });
  const files = { 'a.js': 'v2' };
  const hist = [{ id: 'm1', role: 'user', content: 'x' }, { id: 'm2', role: 'assistant', content: 'y' }];
  // No undo stack to update: a restore that changed the transcript but not V5's snaps would leave them disagreeing.
  const out = await s.restore({ stepId: 'st', scope: 'both', files, conversation: { hist } });
  assert.equal(out.ok, false);
  assert.equal(files['a.js'], 'v2', 'the files were not restored either');
  assert.equal(hist.length, 2, 'the transcript is untouched');
});

test('snapshots: a boundary that is no longer in the transcript is refused, not approximated', async () => {
  const s = store();
  await s.capture({ stepId: 'st', files: { 'a.js': 'v1' }, boundary: { messageId: 'gone' } });
  const hist = [{ id: 'm1', role: 'user', content: 'x' }];
  const out = await s.restore({ stepId: 'st', scope: 'conversation', conversation: { hist, snaps: [] } });
  assert.equal(out.ok, false);
  assert.deepEqual(out.refused.map((r) => r.why), ['boundary-missing']);
  assert.equal(hist.length, 1);
});

test('snapshots: the oldest snapshot is dropped with a reason when the store is full', async () => {
  const db = memoryDb();
  // One 12-byte file per snapshot, and room for two of them.
  const s = createSnapshotStore({ db, limits: { totalBytes: 24 } });
  await s.capture({ stepId: 'a', files: { 'x.js': 'a'.repeat(12) } });
  await s.capture({ stepId: 'b', files: { 'y.js': 'b'.repeat(12) } });
  const third = await s.capture({ stepId: 'c', files: { 'z.js': 'c'.repeat(12) } });
  assert.equal(third.dropped.length >= 1, true, 'something was dropped to make room');
  assert.equal(third.dropped[0].reason, 'total-cap');
  const list = await s.list();
  assert.equal(list.some((x) => x.stepId === 'a'), false, 'the oldest went first');
  assert.equal(list.some((x) => x.stepId === 'c'), true);
  assert.equal(bytesOf('abc'), 3, 'the caps are counted in UTF-8 bytes');
  // Eviction goes through the same collection: the dropped copy's blobs do not stay behind.
  const referencedHashes = new Set();
  for (const snap of db.data.snapshots.values()) for (const e of snap.entries || []) if (e.sha256) referencedHashes.add(e.sha256);
  assert.deepEqual([...db.data.blobs.keys()].filter((k) => !referencedHashes.has(k)), [], 'nothing is held that no copy uses');
});

test('snapshots: a step whose writes were never recorded is refused, never reported as nothing changed', async () => {
  // A copy with no recordStep over it: what the step itself wrote is unknown, so no path can be told apart from a later edit by
  // the user. Restoring nothing and saying "ok" would read as "you are already there" about a step that did change the project.
  const s = store();
  await s.capture({ stepId: 'step-1', files: { 'a.js': 'v1' }, boundary: { messageId: 'm1' } });
  const files = { 'a.js': 'v2' };
  for (const scope of ['files', 'both']) {
    const hist = [{ id: 'm1', role: 'user', content: 'x' }];
    const out = await s.restore({ stepId: 'step-1', scope, files, conversation: { hist, snaps: [] } });
    assert.equal(out.ok, false, scope);
    assert.deepEqual(out.refused.map((r) => r.why), ['not-recorded'], scope);
    assert.deepEqual(files, { 'a.js': 'v2' }, `${scope}: the project is untouched`);
  }
  // The same copy, once its step is recorded, restores normally: the refusal is about the missing record, not the copy.
  await s.recordStep({ stepId: 'step-1', written: [{ path: 'a.js', content: 'v2' }] });
  const ok = await s.restore({ stepId: 'step-1', scope: 'files', files });
  assert.equal(ok.ok, true);
  assert.equal(files['a.js'], 'v1');
});

test('snapshots: a blob write refused because the store is sealed is thrown as sealed, never recorded as a full quota', async () => {
  const db = memoryDb();
  const put = db.put.bind(db);
  let armed = true;
  db.put = async (s, v) => { if (armed && s === 'blobs') { armed = false; throw Object.assign(new Error('sealed'), { code: 'sealed' }); } return put(s, v); };
  const s = createSnapshotStore({ db });
  await assert.rejects(() => s.capture({ stepId: 'step-1', files: { 'a.js': 'x' } }), (e) => e.code === 'sealed');
  assert.deepEqual(await s.list(), [], 'nothing was recorded as a copy');
  const quota = await createSnapshotStore({ db: (() => { const d = memoryDb(); d.state.failPuts = 1; return d; })() }).capture({ stepId: 'step-1', files: { 'a.js': 'x' } });
  assert.equal(quota.entries[0].reason, 'quota', 'a real quota failure is still recorded as one');
});

test('snapshots: a blob write refused because the store MOVED is thrown as moved, never recorded as a full quota', async () => {
  const db = memoryDb();
  const put = db.put.bind(db);
  let armed = true;
  db.put = async (s, v) => { if (armed && s === 'blobs') { armed = false; throw Object.assign(new Error('moved'), { code: 'moved' }); } return put(s, v); };
  const s = createSnapshotStore({ db });
  await assert.rejects(() => s.capture({ stepId: 'step-1', files: { 'a.js': 'x' } }), (e) => e.code === 'moved');
  assert.deepEqual(await s.list(), [], 'nothing was recorded as a copy');
});

test('S2: a failed write is "quota" only when the browser said quota; any other failure is "write-failed"; sealed, moved, moving and no-store are thrown, not recorded', async () => {
  const mk = (err) => { const data = new Map(); return { async get() { return null; }, async put(s, v) { if (s === 'blobs') throw err; data.set(v.id, v); return v.id; }, async del() {}, async all() { return []; } }; };
  const run = (err) => createSnapshotStore({ db: mk(err), sha256: (t) => 'h' + t.length }).capture({ stepId: 's', files: { 'a.js': 'a' } });
  const q = new Error('full'); q.name = 'QuotaExceededError';
  assert.equal((await run(q)).entries[0].reason, 'quota');
  assert.equal((await run(new Error('disk on fire'))).entries[0].reason, 'write-failed');
  for (const code of ['sealed', 'moved', 'moving', 'no-store']) await assert.rejects(run(Object.assign(new Error(code), { code })), (e) => e.code === code);
});
