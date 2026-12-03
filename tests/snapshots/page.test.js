// P7 post-10, idea 3, slice 2: the snapshots as the page uses them - where a step begins and ends in V5's own code, the three
// restores, and the undo. The store here is the real one over an in-memory database, so what these tests pin is the page's
// wiring: that the copy is taken before the step writes, that the step's own writes are what a restore compares against, and
// that every outcome reaches a person as words - a refusal never as a success.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshotStore } from '../../packages/snapshots/store.js';
import { createPageSnapshots, snapshotLines, messageId, ensureIds, reasonKey, toneOf, undoable, pluralForm } from '../../packages/snapshots/page.js';
import { t } from '../../packages/tool-runtime/strings.js';

/** The database interface the store needs, in memory. */
function memoryDb() {
  const data = { blobs: new Map(), snapshots: new Map(), journal: new Map(), meta: new Map() };
  return {
    data,
    async get(store, key) { return data[store].has(key) ? JSON.parse(JSON.stringify(data[store].get(key))) : null; },
    async put(store, value) { data[store].set(value.id, JSON.parse(JSON.stringify(value))); return value.id; },
    async del(store, key) { data[store].delete(key); },
    async all(store) { return [...data[store].values()].map((v) => JSON.parse(JSON.stringify(v))); },
  };
}

/** A page over a real store, with the project map and V5's two arrays as the caller holds them. */
function pageOf(options) {
  const o = options || {};
  const files = o.files || {};
  const hist = o.hist || [];
  const snaps = o.snaps || [];
  const changes = [];
  const store = o.store || createSnapshotStore({ db: memoryDb(), now: (() => { let n = 1000; return () => (n += 1); })() });
  const page = createPageSnapshots({
    store,
    files: () => files,
    hist: () => hist,
    snaps: () => snaps,
    lang: o.lang || 'en',
    onChange: (e) => { changes.push(e); },
  });
  return { page, files, hist, snaps, store, changes };
}

/** A step as V5 runs one: the copy is taken, then the build writes files, then save() records the step. */
async function step(p, write) {
  await p.page.begin();
  write(p.files);
  return p.page.end();
}

test('snapshots/page: the copy is taken before the step writes, even when the step writes immediately', async () => {
  const p = pageOf({ files: { 'app.js': 'let a = 1;' } });
  // The step writes in the same tick begin() was called in - before its first await resolves. A copy taken a microtask later
  // would already hold this text and restore nothing, which is the bug this pins.
  const opening = p.page.begin();
  p.files['app.js'] = 'let a = 2;';
  await opening;
  await p.page.end();
  const out = await p.page.restore('files');
  assert.equal(out.ok, true);
  assert.equal(out.tone, 'ok', 'a restore that refused nothing is drawn as done');
  assert.deepEqual([...out.restored], ['app.js']);
  assert.equal(p.files['app.js'], 'let a = 1;', 'the file is back to what it was before the step');
});

test('snapshots/page: a save in the same tick the step started still records the step', async () => {
  // A fast build: V5 pushes the undo copy and saves again in the same tick. end() is called while begin() is still opening its
  // step, so it has to wait for that step rather than find nothing - otherwise the step is never recorded and every restore of
  // it is refused as an unrecorded step.
  const p = pageOf({ files: { 'app.js': 'v1' } });
  const opening = p.page.begin();
  p.files['app.js'] = 'v2';
  const ended = await p.page.end();
  await opening;
  assert.ok(ended, 'the save ended a step');
  assert.equal(ended.stepId, 'step-1');
  assert.deepEqual(ended.written, ['app.js']);
  const out = await p.page.restore('files');
  assert.equal(out.ok, true, [...out.lines].join(' | '));
  assert.equal(p.files['app.js'], 'v1');
});

test('snapshots/page: a step records what it wrote, created and deleted', async () => {
  const p = pageOf({ files: { 'app.js': 'v1', 'gone.js': 'bye' } });
  const ended = await step(p, (files) => {
    files['app.js'] = 'v2';
    files['new.js'] = 'brand new';
    delete files['gone.js'];
  });
  assert.deepEqual(ended.written.sort(), ['app.js', 'new.js']);
  assert.deepEqual(ended.created, ['new.js']);
  assert.deepEqual(ended.deleted, ['gone.js']);
  const current = await p.page.current();
  assert.equal(current.id, 'step-1');
  assert.equal(current.entries, 2, 'the copy holds the two files the project had');
  // A restore puts the written file back, removes the file the step created, and recreates the one it deleted.
  const out = await p.page.restore('files');
  assert.deepEqual(p.files, { 'app.js': 'v1', 'gone.js': 'bye' });
  assert.deepEqual([...out.restored].sort(), ['app.js', 'gone.js']);
  assert.deepEqual([...out.removed], ['new.js']);
});

test('snapshots/page: a file the user edited after the step is refused, and the words say so', async () => {
  const p = pageOf({ files: { 'app.js': 'v1' }, lang: 'en' });
  await step(p, (files) => { files['app.js'] = 'v2'; });
  // The user's own edit, after the step: their work, not the step's.
  p.files['app.js'] = 'mine';
  const out = await p.page.restore('files');
  assert.equal(p.files['app.js'], 'mine', 'the edit is left alone');
  assert.deepEqual(out.refused.map((r) => r.why), ['changed']);
  // The store reports ok for the restore that did happen; the row must still be drawn as a refusal.
  assert.equal(out.tone, 'refused', 'a restore that refused a path is drawn as a refusal');
  const lines = [...out.lines];
  assert.equal(lines.some((l) => l === t('en', 'snap.done.restored.one', { count: 1 })), false, 'no line claims a file came back');
  assert.equal(lines.includes(t('en', 'snap.failed')), false, 'it was not a refusal of the whole restore either');
  const refusal = t('en', 'snap.refusedLine', { path: 'app.js', why: t('en', 'snap.refused.changed') });
  assert.ok(lines.includes(refusal), lines.join(' | '));
  // And in Arabic, the same refusal in the same shape.
  const ar = pageOf({ files: { 'app.js': 'v1' }, lang: 'ar' });
  await step(ar, (files) => { files['app.js'] = 'v2'; });
  ar.files['app.js'] = 'mine';
  const arOut = await ar.page.restore('files');
  assert.ok([...arOut.lines].includes(t('ar', 'snap.refusedLine', { path: 'app.js', why: t('ar', 'snap.refused.changed') })), [...arOut.lines].join(' | '));
});

test('snapshots/page: a step whose writes were never recorded is refused, not reported as nothing changed', async () => {
  const p = pageOf({ files: { 'app.js': 'v1' } });
  // A copy with no step recorded over it: the page's own end() could not record it (a refused write, a thrown diff).
  await p.store.capture({ stepId: 'step-1', files: { 'app.js': 'v1' }, boundary: null });
  p.files['app.js'] = 'v2';
  const out = await p.page.restore('files');
  assert.equal(out.ok, false);
  assert.deepEqual(out.refused.map((r) => r.why), ['not-recorded']);
  assert.equal(out.tone, 'refused');
  assert.equal(p.files['app.js'], 'v2', 'nothing is touched');
  const lines = [...out.lines];
  assert.ok(lines.includes(t('en', 'snap.failed')), lines.join(' | '));
  assert.ok(lines.includes(t('en', 'snap.refused.notRecorded')), lines.join(' | '));
  assert.equal(lines.includes(t('en', 'snap.done.nothing')), false, 'a refusal never reads as "nothing changed"');
  assert.equal(p.changes.length, 0, 'and nothing was redrawn as if something had changed');
});

test('snapshots/page: with no step at all, the restore says there is no copy', async () => {
  for (const lang of ['ar', 'en']) {
    const p = pageOf({ files: { 'app.js': 'v1' }, lang });
    const out = await p.page.restore('files');
    assert.equal(out.ok, false);
    assert.deepEqual(out.refused.map((r) => r.why), ['no-snapshot']);
    assert.equal(out.tone, 'refused');
    assert.deepEqual([...out.lines], [t(lang, 'snap.failed'), t(lang, 'snap.refused.noSnapshot')]);
    assert.deepEqual(p.files, { 'app.js': 'v1' });
    assert.equal(p.changes.length, 0, 'nothing changed, so nothing was redrawn for a change');
  }
});

test('snapshots/page: a conversation restore cuts the step\'s model output and keeps the user\'s messages', async () => {
  const hist = [{ role: 'user', content: 'build me a page' }];
  const p = pageOf({ files: { 'app.js': 'v1' }, hist, snaps: [] });
  await p.page.begin();
  // The step: the model answers, the user says one more thing.
  hist.push({ role: 'assistant', content: 'here is the page' });
  hist.push({ role: 'user', content: 'thanks' });
  p.files['app.js'] = 'v2';
  await p.page.end();
  assert.equal(typeof hist[0].id, 'string', 'every message carries an id after the step');

  const out = await p.page.restore('conversation');
  assert.equal(out.ok, true);
  assert.equal(hist.length, 2, 'the assistant answer is gone, the user messages stay');
  assert.deepEqual(hist.map((m) => m.content), ['build me a page', 'thanks']);
  assert.equal(out.dropped.count, 1);
  assert.deepEqual([...out.dropped.ids], [messageId({ role: 'assistant', content: 'here is the page' }, 1)]);
  assert.equal(p.snaps.length, 1, 'V5\'s own undo stack was brought along in the same action');
  assert.deepEqual(p.snaps[0].map((m) => m.content), ['build me a page', 'thanks']);
  const lines = [...out.lines];
  assert.ok(lines.includes(t('en', 'snap.dropped.one', { count: 1 })), lines.join(' | '));
  assert.equal(lines.some((l) => /1 messages/.test(l)), false, 'one message is not "1 messages"');
});

test('snapshots/page: the undo of a restore puts back what it removed, and says how many', async () => {
  const hist = [{ role: 'user', content: 'build me a page' }];
  const p = pageOf({ files: { 'app.js': 'v1' }, hist, snaps: [] });
  await p.page.begin();
  hist.push({ role: 'assistant', content: 'here is the page' });
  p.files['app.js'] = 'v2';
  await p.page.end();
  const out = await p.page.restore('both');
  assert.equal(out.ok, true);
  assert.equal(p.files['app.js'], 'v1');
  assert.equal(hist.length, 1);
  assert.ok(p.page.last(), 'the restore is remembered so it can be undone');

  const back = await p.page.undo();
  assert.equal(back.ok, true);
  assert.equal(p.files['app.js'], 'v2', 'the file the restore replaced is back');
  assert.deepEqual(hist.map((m) => m.content), ['build me a page', 'here is the page'], 'and the message it dropped');
  assert.equal(back.returned.count, 1);
  assert.equal(back.tone, 'ok');
  const lines = [...back.lines];
  assert.ok(lines.includes(t('en', 'snap.returned.one', { count: 1 })), lines.join(' | '));
  assert.equal(p.page.last(), null, 'the undo is not itself undoable');
  // A second undo has nothing to go back to, and says so instead of pretending.
  const again = await p.page.undo();
  assert.equal(again.ok, false);
  assert.deepEqual([...again.lines], [t('en', 'snap.failed'), t('en', 'snap.refused.noSnapshot')]);
});

test('snapshots/page: the undo is used once, then walks back to the restore before it', async () => {
  const p = pageOf({ files: { 'app.js': 'v1' } });
  await step(p, (files) => { files['app.js'] = 'v2'; });
  const first = await p.page.restore('files');
  assert.equal(p.files['app.js'], 'v1');
  const back = await p.page.undo();
  assert.equal(p.files['app.js'], 'v2');
  assert.equal(first.ok && back.ok, true);
  // The copy the undo consumed is spent: the same restore again takes a fresh copy rather than replaying a stale one.
  const again = await p.page.restore('files');
  assert.equal(again.ok, true);
  assert.equal(p.files['app.js'], 'v1');
  assert.notEqual(again.before, first.before, 'each restore gets its own slot');
});

test('snapshots/page: the panel is told to redraw only when something was restored', async () => {
  const p = pageOf({ files: { 'app.js': 'v1' } });
  await step(p, (files) => { files['app.js'] = 'v2'; });
  const out = await p.page.restore('files');
  assert.equal(out.ok, true);
  assert.equal(p.changes.length, 1);
  assert.equal(p.changes[0].scope, 'files');
  // A redraw that throws must not undo the restore that already happened.
  const q = pageOf({ files: { 'app.js': 'v1' } });
  await step(q, (files) => { files['app.js'] = 'v2'; });
  const store = q.store;
  const page = createPageSnapshots({ store, files: () => q.files, hist: () => [], snaps: () => [], lang: 'en', onChange: () => { throw new Error('draw failed'); } });
  const res = await page.restore('files');
  assert.equal(res.ok, true);
  assert.equal(q.files['app.js'], 'v1');
});

test('snapshots/page: message ids are derived from place and text, and written onto the live message', () => {
  const hist = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }];
  const same = ensureIds(hist);
  assert.equal(same, hist, 'the same array comes back');
  assert.equal(hist[0].id, messageId({ role: 'user', content: 'a' }, 0));
  assert.notEqual(hist[0].id, hist[1].id);
  // Derived, so re-deriving is stable; a message that moves is a different id, which is why a boundary that no longer
  // matches is refused rather than approximated.
  const again = ensureIds(JSON.parse(JSON.stringify(hist)));
  assert.deepEqual(again.map((m) => m.id), hist.map((m) => m.id));
  assert.notEqual(messageId({ role: 'user', content: 'a' }, 1), hist[0].id, 'the place is part of the id');
  assert.notEqual(messageId({ role: 'user', content: 'a' }, 0), messageId({ role: 'user', content: 'z' }, 0), 'and so is the text');
  // A message that already has an id keeps it.
  const held = [{ role: 'user', content: 'a', id: 'mine' }];
  ensureIds(held);
  assert.equal(held[0].id, 'mine');
  // A hist that is not an array is not a crash.
  assert.deepEqual(ensureIds(null), []);
});

test('snapshots/page: the tone is a refusal for anything that was refused, and done only when nothing was', () => {
  assert.equal(toneOf({ ok: true, refused: [] }), 'ok');
  assert.equal(toneOf({ ok: true, refused: [{ path: 'a.js', why: 'changed' }] }), 'refused');
  assert.equal(toneOf({ ok: false, refused: [{ path: null, why: 'no-snapshot' }] }), 'refused');
  assert.equal(toneOf({ ok: false }), 'refused');
  assert.equal(toneOf(null), 'refused');
});

test('snapshots/page: the undo is offered only for a restore that changed something', () => {
  assert.equal(undoable({ ok: true, before: 'before-restore:step-1:1', restored: ['a.js'], removed: [], dropped: null, returned: null }), true);
  assert.equal(undoable({ ok: true, before: 'before-restore:step-1:1', restored: [], removed: ['b.js'], dropped: null, returned: null }), true);
  assert.equal(undoable({ ok: true, before: 'before-restore:step-1:1', restored: [], removed: [], dropped: { count: 2 }, returned: null }), true);
  // Everything refused: the restore changed nothing, so there is nothing to undo and no button is drawn for it.
  assert.equal(undoable({ ok: true, before: 'before-restore:step-1:1', restored: [], removed: [], refused: [{ path: 'a.js', why: 'changed' }], dropped: null, returned: null }), false);
  assert.equal(undoable({ ok: false, before: null, restored: [], removed: [] }), false);
  // A restore that changed something but took no copy of what it replaced cannot be undone, so no undo is offered.
  assert.equal(undoable({ ok: true, before: null, restored: ['a.js'], removed: [] }), false);
  assert.equal(undoable(null), false);
  // And the page's own results carry it: a refusal with nothing restored offers no undo, a real restore does.
  const p = pageOf({ files: { 'app.js': 'v1' } });
  return (async () => {
    await step(p, (files) => { files['app.js'] = 'v2'; });
    p.files['app.js'] = 'mine';
    const refused = await p.page.restore('files');
    assert.equal(refused.undoable, false, 'nothing was restored, so nothing is offered to undo');
    p.files['app.js'] = 'v2';
    const ok = await p.page.restore('files');
    assert.equal(ok.undoable, true);
  })();
});

test('snapshots/page: a count takes its own form in each language, never "1 files"', () => {
  assert.equal(pluralForm('en', 1), 'one');
  assert.equal(pluralForm('en', 2), 'other');
  assert.equal(pluralForm('ar', 1), 'one');
  assert.equal(pluralForm('ar', 2), 'two');
  assert.equal(pluralForm('ar', 5), 'few');
  assert.equal(pluralForm('ar', 11), 'many');
  assert.deepEqual([...snapshotLines({ ok: true, restored: ['a.js'], removed: [], refused: [] }, 'en')], ['1 file restored'], 'one file, not "1 files"');
  assert.deepEqual([...snapshotLines({ ok: true, restored: ['a.js', 'b.js'], removed: [], refused: [] }, 'en')], ['2 files restored']);
  assert.deepEqual([...snapshotLines({ ok: true, restored: ['a.js'], removed: [], refused: [] }, 'ar')], [t('ar', 'snap.done.restored.one', { count: 1 })]);
  assert.deepEqual([...snapshotLines({ ok: true, restored: ['a.js', 'b.js'], removed: [], refused: [] }, 'ar')], [t('ar', 'snap.done.restored.two', { count: 2 })]);
  assert.deepEqual([...snapshotLines({ ok: true, restored: ['a', 'b', 'c', 'd', 'e'], removed: [], refused: [] }, 'ar')], [t('ar', 'snap.done.restored.few', { count: 5 })]);
  assert.deepEqual([...snapshotLines({ ok: true, restored: [], removed: [], dropped: { count: 1 }, returned: null, refused: [] }, 'en')], ['1 message was removed from the conversation']);
  assert.deepEqual([...snapshotLines({ ok: true, restored: [], removed: [], dropped: null, returned: { count: 1 }, refused: [] }, 'en')], ['1 message came back to where it was']);
  assert.deepEqual([...snapshotLines({ ok: true, restored: [], removed: ['a.js'], refused: [] }, 'en')], ['1 file the step created was removed']);
});

test('snapshots/page: reason codes become string keys, and a missing word falls back to the key', () => {
  assert.equal(reasonKey('no-conversation'), 'snap.refused.noConversation');
  assert.equal(reasonKey('boundary-missing'), 'snap.refused.boundaryMissing');
  assert.equal(reasonKey('changed'), 'snap.refused.changed');
  const lines = snapshotLines({ ok: false, refused: [{ path: null, why: 'a-reason-with-no-word' }] }, 'en');
  assert.deepEqual([...lines], [t('en', 'snap.failed'), 'snap.refused.aReasonWithNoWord']);
  // A restore that restored nothing and refused nothing says exactly that, and nothing more.
  assert.deepEqual([...snapshotLines({ ok: true, restored: [], removed: [], refused: [] }, 'ar')], [t('ar', 'snap.done.nothing')]);
});

test('snapshots/page: a page without a store or a project map is refused at construction', () => {
  assert.throws(() => createPageSnapshots({ files: () => ({}) }), /a snapshot store is required/);
  assert.throws(() => createPageSnapshots({ store: { capture: () => null } }), /the project map is required/);
});

// ---- the sealed store, said to a person ----
// While the step history is being moved the old store refuses every write with code 'sealed'. Before this, a refused blob write was
// recorded as "quota" (a wrong reason on screen), and a step that could not start was swallowed with no message at all.
function sealable() {
  const db = memoryDb();
  const state = { sealed: false };
  const put = db.put.bind(db);
  db.put = async (s, v) => { if (state.sealed) throw Object.assign(new Error('sealed'), { code: 'sealed' }); return put(s, v); };
  return { db, state };
}
test('snapshots/page: a step that cannot start because the store is sealed says so, and nothing is recorded as a full quota', async () => {
  const { db, state } = sealable();
  const store = createSnapshotStore({ db, now: (() => { let n = 1000; return () => (n += 1); })() });
  const p = pageOf({ store, files: { 'app.js': 'v1' } });
  await p.page.begin(); await p.page.end();
  state.sealed = true;
  p.files['app.js'] = 'v2';
  await assert.rejects(() => p.page.begin(), (e) => e && e.code === 'sealed');
  const list = await store.list();
  assert.ok(list.every((s) => s.status === 'complete'), 'no snapshot was recorded as incomplete for a reason that is not true');
  assert.ok(!JSON.stringify(list).includes('quota'));
});
test('snapshots/page: a restore on a sealed store is a refusal with its own sentence, in both languages, never a raw error', async () => {
  const { db, state } = sealable();
  const store = createSnapshotStore({ db, now: (() => { let n = 1000; return () => (n += 1); })() });
  for (const lang of ['en', 'ar']) {
    const p = pageOf({ store, files: { 'app.js': 'v1' }, lang });
    await p.page.begin(); p.files['app.js'] = 'v2'; await p.page.end();
    state.sealed = true;
    const out = await p.page.restore('files');
    state.sealed = false;
    assert.equal(out.tone, 'refused'); assert.equal(out.ok, false); assert.equal(out.undoable, false);
    const want = t(lang, 'snap.refused.sealed');
    assert.ok(want && want !== 'snap.refused.sealed', 'the sentence exists');
    assert.ok(out.lines.includes(want), `${lang}: the sealed sentence is shown: ${JSON.stringify(out.lines)}`);
    assert.ok(!out.lines.some((l) => /sealed|Error|code/.test(l) && lang === 'ar'), 'no English or raw text in the Arabic lines');
    assert.equal(p.files['app.js'], 'v2', 'files unchanged');
    const undo = await p.page.undo();
    assert.equal(undo.tone, 'refused');
  }
});
test('snapshots/page: the sentence for a step that was not saved, and for a restore that was refused, are two different true sentences', () => {
  for (const lang of ['ar', 'en']) {
    const a = t(lang, 'snap.refused.sealed'); const b = t(lang, 'snap.refused.sealedBegin');
    assert.ok(a !== 'snap.refused.sealed' && b !== 'snap.refused.sealedBegin' && a !== b);
  }
});

test('snapshots/page: an undo that meets a sealed store is a refusal with the sealed sentence, and the undo is still there afterwards', async () => {
  const { db, state } = sealable();
  const store = createSnapshotStore({ db, now: (() => { let n = 1000; return () => (n += 1); })() });
  const p = pageOf({ store, files: { 'app.js': 'v1' }, lang: 'ar' });
  await p.page.begin(); p.files['app.js'] = 'v2'; await p.page.end();
  const first = await p.page.restore('files');
  assert.equal(first.undoable, true, 'a real restore happened and can be undone');
  state.sealed = true;
  const undo = await p.page.undo();
  assert.equal(undo.tone, 'refused');
  assert.ok(undo.lines.includes(t('ar', 'snap.refused.sealed')));
  state.sealed = false;
  const again = await p.page.undo();
  assert.equal(again.ok, true, 'the undo was kept, so it works once the move is over');
});

test('snapshots/page: a capture refused before it wrote anything is said when the step closes, not swallowed as "recorded"', async () => {
  for (const code of ['moving', 'no-store']) {
    const real = createSnapshotStore({ db: memoryDb() });
    const store = { ...real, capture: async () => { throw Object.assign(new Error(code), { code }); } };
    const p = pageOf({ files: { 'a.js': '1' }, store });
    await p.page.begin().catch(() => {}); // begin() itself also rejects with the same refusal; the closing must not forget it
    p.files['a.js'] = '2';
    await assert.rejects(p.page.end(), (e) => e.code === code);
  }
});
test('snapshots/page: a capture the store recorded as incomplete does not stop the step from closing', async () => {
  const real = createSnapshotStore({ db: memoryDb() });
  const store = { ...real, capture: async () => { throw new Error('plain'); }, recordStep: async () => { recorded += 1; return {}; } };
  let recorded = 0;
  const p = pageOf({ files: { 'a.js': '1' }, store });
  await p.page.begin().catch(() => {}); // begin() itself also rejects with the same refusal; the closing must not forget it
  p.files['a.js'] = '2';
  const out = await p.page.end();
  assert.deepEqual(out.written, ['a.js'], 'the step really changed a file');
  assert.equal(recorded, 1, 'and the step was recorded');
});
