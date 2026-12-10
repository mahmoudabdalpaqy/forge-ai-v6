// tests/persistence/backup-ui.test.js
// The backup block in Settings draws what the model says and offers nothing the model did not say it can honour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBackupPanel, retentionWarning, RETENTION_LINE_BYTES } from '../../packages/persistence/backup-ui.js';
import { createHash } from 'node:crypto';
import { runFold, listBackups, restoreBackup, removeBackup } from '../../packages/persistence/snapshot-fold.js';
import { memoryTarget, memorySource } from '../../packages/persistence/snapshot-fold-targets.js';
import { shellT } from '../../packages/tool-runtime/shell.js';

function fakeDoc() {
  const mk = (tag) => ({ tag, id: '', className: '', textContent: '', disabled: false, attrs: {}, children: [], handlers: {},
    setAttribute(k, v) { this.attrs[k] = String(v); }, appendChild(c) { this.children.push(c); return c; }, addEventListener(e, f) { this.handlers[e] = f; } });
  return { createElement: mk };
}
const t = (lang) => (k, p) => shellT(lang, k, p);
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const buttons = (n) => walk(n).filter((x) => x.tag === 'button');
const texts = (n) => walk(n).filter((x) => x.textContent).map((x) => x.textContent);
const ok = (id, extra = {}) => ({ id, kind: 'pre-fold', at: Date.UTC(2026, 11, 3, 8, 0), state: 'ok', reason: null, restorable: true, counts: { snapshots: 2, restoreLog: 1 }, ...extra });
const draw = (view, o = {}) => { const doc = fakeDoc(); const box = doc.createElement('div'); const node = renderBackupPanel({ doc, box, t: t(o.lang || 'ar'), lang: o.lang || 'ar', view, ...o }); return node; };

test('nothing to show: a title and one plain line, no button of any kind', () => {
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'none', own: null, backups: [], rollback: null }, { lang });
    assert.deepEqual(texts(n), [shellT(lang, 'shell.backup.title'), shellT(lang, 'shell.backup.empty')]);
    assert.equal(buttons(n).length, 0);
  }
});

test('a healthy backup: restore is enabled and calls back with the id; every text line is dir=auto', () => {
  const calls = [];
  const n = draw({ fold: 'none', own: null, backups: [ok('b1')], rollback: null }, { onRestore: (id) => calls.push(id) });
  const [b] = buttons(n);
  assert.equal(b.disabled, false); assert.equal(b.attrs['data-backup-restore'], 'b1');
  b.handlers.click();
  assert.deepEqual(calls, ['b1']);
  const lines = walk(n).filter((x) => x.tag === 'div' && x.textContent);
  assert.ok(lines.length >= 3 && lines.every((l) => l.attrs.dir === 'auto'), 'Arabic reads right to left inside each line');
});

test('a damaged backup: NO restore button at all, the state and the reason are in words, and nothing is offered as a rollback', () => {
  for (const reason of ['checksum', 'manifest', 'pin', 'unreadable']) {
    const n = draw({ fold: 'done', own: 'b1', backups: [ok('b1', { state: 'damaged', reason, restorable: false })], rollback: null });
    assert.ok(!buttons(n).some((b) => b.attrs['data-backup-restore']), `${reason}: no restore button for a damaged backup`);
    const all = texts(n);
    assert.ok(all.includes(shellT('ar', 'shell.backup.state.bad')) && all.includes(shellT('ar', `shell.backup.reason.${reason}`)), reason);
    const go = buttons(n).find((b) => b.attrs['data-backup-rollback-go']);
    assert.ok(go && go.disabled === true, 'the rollback button is disabled');
    assert.ok(all.includes(shellT('ar', 'shell.backup.rollback.gone')), 'and its reason is on screen');
  }
});

test('a backup the model says is not restorable is a disabled button with the model\'s reason beside it', () => {
  const n = draw({ fold: 'done', own: 'b2', backups: [ok('old', { restorable: false, why: 'rollback-predates-fold' }), ok('b2')], rollback: { id: 'b2', offered: true } });
  const old = buttons(n).find((b) => b.attrs['data-backup-restore'] === 'old');
  assert.equal(old.disabled, true);
  assert.ok(texts(n).includes(shellT('ar', 'shell.backup.blocked.rollback-predates-fold')));
});

test('after a fold: the rollback is offered with its warning, and pressing it calls back; a second window (not the writer) gets the reason instead', () => {
  let went = 0;
  const view = { fold: 'done', own: 'b1', backups: [ok('b1')], rollback: { id: 'b1', offered: true } };
  const n = draw(view, { onRollback: () => { went += 1; } });
  const go = buttons(n).find((b) => b.attrs['data-backup-rollback-go']);
  assert.equal(go.disabled, false); go.handlers.click(); assert.equal(went, 1);
  assert.ok(texts(n).includes(shellT('ar', 'shell.backup.rollback.warn')));
  const m = draw(view, { canWrite: false });
  assert.ok(buttons(m).every((b) => b.disabled === true), 'no button works in a window that is not the writer');
  assert.ok(texts(m).includes(shellT('ar', 'shell.backup.blocked.not-the-writer')));
});

test('a fold that is running: nothing is offered, the reason says why; busy disables everything; results are said', () => {
  const n = draw({ fold: 'running', own: null, backups: [ok('b1', { restorable: false, why: 'fold-running' })], rollback: null });
  assert.ok(buttons(n).every((b) => b.disabled));
  assert.ok(texts(n).filter((x) => x === shellT('ar', 'shell.backup.blocked.fold-running')).length >= 1);
  const busy = draw({ fold: 'none', own: null, backups: [ok('b1')], rollback: null }, { busy: true });
  assert.ok(buttons(busy).every((b) => b.disabled));
  const done = draw({ fold: 'none', own: null, backups: [ok('b1')], rollback: null }, { result: { state: 'restored' } });
  assert.ok(texts(done).includes(shellT('ar', 'shell.backup.done')));
  const no = draw({ fold: 'none', own: null, backups: [], rollback: null }, { result: { state: 'refused', reason: 'backup-damaged' }, lang: 'en' });
  assert.ok(texts(no).includes('Not restored: That backup is damaged.'));
});

test('the Arabic strings carry no Latin letters (nothing to isolate) and every key exists in both languages', () => {
  const keys = Object.keys(JSON.parse(JSON.stringify(Object.fromEntries([])))); void keys;
  const probe = ['title', 'empty', 'kind.preFold', 'kind.beforeRestore', 'kind.other', 'steps.one', 'steps.two', 'steps.few', 'steps.many', 'state.ok', 'state.bad', 'reason.checksum', 'reason.manifest', 'reason.pin', 'reason.unreadable',
    'blocked.fold-running', 'blocked.rollback-predates-fold', 'blocked.not-the-writer', 'blocked.not-restorable', 'restore', 'rollback.title', 'rollback.warn', 'rollback.button', 'rollback.gone', 'done', 'refused', 'refused.no-such-backup', 'refused.backup-damaged'];
  for (const k of probe) {
    const ar = shellT('ar', `shell.backup.${k}`); const en = shellT('en', `shell.backup.${k}`);
    assert.ok(ar && !ar.startsWith('shell.backup') && en && !en.startsWith('shell.backup'), k);
    assert.ok(!/[A-Za-z]/.test(ar.replace(/\{[a-z]+\}/g, '')), `${k}: Arabic line has no Latin letters`);
  }
});

test('a fold refused for a store the app does not know: the person sees what was found, what happens if he chooses, and that nothing was deleted; the choice is a button, never automatic', () => {
  for (const lang of ['ar', 'en']) {
    const calls = [];
    const n = draw({ fold: 'none', own: null, backups: [], rollback: null }, { lang, foldRefusal: { reason: 'unknown-store', stores: ['notes', 'drafts'] }, onKeepUnknown: () => calls.push('keep') });
    const all = texts(n).join('\n');
    assert.ok(all.includes('notes') && all.includes('drafts'), 'the store names are shown');
    assert.ok(all.includes(shellT(lang, 'shell.backup.unknown.nothing')), 'it says nothing was deleted');
    const b = buttons(n);
    assert.equal(b.length, 1);
    assert.equal(b[0].attrs['data-fold-keep-unknown'], '1');
    assert.equal(calls.length, 0, 'drawing the refusal chooses nothing');
    b[0].handlers.click();
    assert.deepEqual(calls, ['keep']);
    assert.ok(walk(n).filter((x) => x.tag === 'div' && x.textContent).every((l) => l.attrs.dir === 'auto'));
  }
});

test('the unknown-store choice is disabled with its reason when this tab is not the writer, and while busy', () => {
  const n = draw({ fold: 'none', own: null, backups: [], rollback: null }, { foldRefusal: { reason: 'unknown-store', stores: ['x'] }, canWrite: false });
  assert.equal(buttons(n)[0].disabled, true);
  assert.ok(texts(n).includes(shellT('ar', 'shell.backup.blocked.not-the-writer')));
});

test('a fold refusal for any other reason draws no keep-unknown choice', () => {
  const n = draw({ fold: 'none', own: null, backups: [], rollback: null }, { foldRefusal: { reason: 'open-connection', stores: ['notes'] } });
  assert.equal(buttons(n).length, 0);
});

test('a damaged backup never states a step count (it could not be read, so "0 steps" would be a claim)', () => {
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'none', own: null, backups: [{ ...ok('b1'), state: 'damaged', reason: 'checksum', restorable: false, counts: { snapshots: 0, restoreLog: 0 } }], rollback: null }, { lang });
    const meta = walk(n).filter((x) => x.className === 'backup-item-meta').map((x) => x.textContent).join('');
    assert.equal(/\d|[\u0660-\u0669]/.test(meta.replace(/[٠-٩\d]+[\/:‏،]*/g, '')), false);
    assert.equal(meta.includes(shellT(lang, 'shell.backup.steps.many', { n: 0 })), false, meta);
  }
});

test('the header says how many backups there are and how much room they take: one line, no control; not drawn when there are none', () => {
  const two = { fold: 'none', own: null, backups: [ok('b1', { bytes: 1048576 }), ok('b2', { bytes: 2097152, kind: 'before-restore' })], rollback: null };
  const ar = draw(two, { lang: 'ar' });
  const line = walk(ar).find((x) => x.className === 'backup-total');
  assert.ok(line, 'a total line exists');
  assert.equal(line.textContent, shellT('ar', 'shell.backup.total', { n: '٢', size: `٣ ${shellT('ar', 'shell.backup.unit.mb')}` }));
  assert.equal(line.attrs.dir, 'auto');
  const en = draw(two, { lang: 'en' });
  assert.equal(walk(en).find((x) => x.className === 'backup-total').textContent, shellT('en', 'shell.backup.total', { n: '2', size: `3 ${shellT('en', 'shell.backup.unit.mb')}` }));
  const none = draw({ fold: 'none', own: null, backups: [], rollback: null });
  assert.equal(walk(none).some((x) => x.className === 'backup-total'), false);
});

test('in Arabic every number the panel prints is Arabic-Indic, in one card and across cards; English keeps Western digits', () => {
  const view = { fold: 'none', own: null, backups: [ok('b1', { bytes: 5000, counts: { snapshots: 5, restoreLog: 0 } }), ok('b2', { bytes: 9000, counts: { snapshots: 25, restoreLog: 0 } })], rollback: null };
  const t = texts(draw(view, { lang: 'ar' }));
  assert.ok(t.some((x) => x.includes('٥ خطوات')), t.join(' | '));
  assert.ok(t.some((x) => x.includes('٢٥ خطوة')), t.join(' | '));
  for (const line of t) assert.equal(/[0-9]/.test(line.replace(/\d{1,2}:\d{2}/g, '')), false, `a Western digit in an Arabic line: ${line}`);
  assert.ok(texts(draw(view, { lang: 'en' })).some((x) => x.includes('5 steps')));
});

import { REFUSAL_REASONS, refusalOf } from '../../packages/persistence/backup-ui.js';
import { BACKUP_REASONS, strictReasons, assertBackupReasons } from '../../packages/persistence/snapshot-fold.js';
import { readFileSync } from 'node:fs';

test('every reason a restore can hand the panel has its own sentence in both languages, and none throws', () => {
  assert.ok(REFUSAL_REASONS.length >= 8);
  for (const lang of ['ar', 'en']) {
    const generic = shellT(lang, 'shell.backup.refused', { why: shellT(lang, 'shell.backup.refused.failed') });
    for (const reason of REFUSAL_REASONS) {
      const n = draw({ fold: 'none', own: null, backups: [], rollback: null }, { lang, result: { state: 'refused', reason } });
      const line = walk(n).find((x) => x.id === 'backup-result');
      assert.ok(line && line.textContent.length > 10, `${lang}/${reason}: a sentence is drawn`);
      assert.notEqual(line.textContent, generic, `${lang}/${reason}: it has its own sentence, not the unexpected-failure one`);
    }
    const unknown = draw({ fold: 'none', own: null, backups: [], rollback: null }, { lang, result: { state: 'refused', reason: 'a-reason-nobody-wrote' } });
    assert.equal(walk(unknown).find((x) => x.id === 'backup-result').textContent, generic, 'an unknown reason falls to the plain failure sentence instead of throwing');
  }
});

test('the reasons come from ONE table: no quoted reason literal is left in listBackups, checkRollback or restoreBackup, and every table entry has words', () => {
  const src = readFileSync('packages/persistence/snapshot-fold.js', 'utf8');
  for (const name of ['listBackupsRaw', 'checkRollbackRaw', 'restoreBackupRaw']) {
    const a = src.indexOf(`async function ${name}`);
    const body = src.slice(a, src.indexOf('\n}\n', a));
    assert.equal(/(?:reason|why)\s*(?::|=)\s*['"`]/.test(body) || /\|\|\s*['"`][A-Za-z_-]+['"`]/.test(body), false, `${name} has a reason literal outside the table`);
  }
  assert.ok(Object.keys(BACKUP_REASONS.refused).length >= 9 && Object.keys(BACKUP_REASONS.damaged).length === 4);
  for (const lang of ['ar', 'en']) for (const code of Object.values(BACKUP_REASONS.damaged)) assert.ok(shellT(lang, `shell.backup.reason.${code}`).length > 5, `${lang}: damaged reason ${code} has no sentence`);
});

test('a thrown restore is told apart: already running, a refused write, anything else', () => {
  assert.equal(refusalOf({ code: 'fold:already-running' }), 'already-running');
  assert.equal(refusalOf({ name: 'KeyStoreError', reason: 'write-failed' }), 'write-failed');
  assert.equal(refusalOf(new Error('x')), 'failed');
  assert.equal(refusalOf(null), 'failed');
});

test('a zero-step backup says so in words, in Arabic and English', () => {
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'none', own: null, backups: [ok('b1', { counts: { snapshots: 0, restoreLog: 0 } })], rollback: null }, { lang });
    const meta = walk(n).find((x) => x.className === 'backup-item-meta').textContent;
    assert.ok(meta.includes(shellT(lang, 'shell.backup.steps.zero')), meta);
    assert.equal(meta.split(' - ').pop(), shellT(lang, 'shell.backup.steps.zero'), 'the count part is the word, with no digit');
  }
});

// The table is enforced at RUNTIME, whatever expression made the reason.
test('BACKUP_REASONS is enforced at runtime: an unknown key throws; a ternary or computed reason leaving a function throws; table reasons pass', () => {
  const strict = strictReasons(BACKUP_REASONS.refused, 'refused');
  assert.throws(() => strict.invented, /not a reason/);
  assert.equal(strict.noSuchBackup, 'no-such-backup');
  const dyn = (c) => (c ? 'a-reason' : 'b-reason');
  assert.throws(() => assertBackupReasons({ state: 'refused', reason: dyn(true) }, 'restoreBackup'), /not in BACKUP_REASONS/);
  assert.throws(() => assertBackupReasons({ state: 'refused', reason: ['x', 'y'].join('-') }, 'restoreBackup'), /not in BACKUP_REASONS/);
  assert.throws(() => assertBackupReasons({ backups: [{ restorable: false, state: 'damaged', reason: 'made-up' }] }, 'listBackups'), /not in BACKUP_REASONS/);
  assert.throws(() => assertBackupReasons({ backups: [{ restorable: false, why: undefined }] }, 'listBackups'), /not in BACKUP_REASONS/);
  for (const r of [...Object.values(BACKUP_REASONS.refused), ...Object.values(BACKUP_REASONS.damaged)]) assert.doesNotThrow(() => assertBackupReasons({ state: 'refused', reason: r }, 'x'));
  assert.doesNotThrow(() => assertBackupReasons({ state: 'restored', reason: undefined }, 'x'));
});

// Every reason in the table, as the `why` of a listed backup, must draw a real sentence in both languages, never throw and never show a key.
test('the listing draws a sentence for EVERY refused reason in the table (no throw, no raw key)', () => {
  for (const lang of ['ar', 'en']) {
    for (const why of Object.values(BACKUP_REASONS.refused)) {
      let n;
      assert.doesNotThrow(() => { n = draw({ fold: 'done', own: 'b2', backups: [ok('x', { restorable: false, why })], rollback: null }, { lang }); }, `${lang} ${why} throws in the drawer`);
      const shown = texts(n).filter((s) => /^shell\./.test(s) || s.includes('is not a key'));
      assert.deepEqual(shown, [], `${lang} ${why}: a key reached the screen`);
      assert.ok(texts(n).length >= 3, `${lang} ${why}: a reason line is drawn`);
    }
  }
});


// ---- retention: a warning and one manual delete per item, never a cap ----------------------------------------------------------

const many = (n) => Array.from({ length: n }, (_, i) => ok('b' + i, { bytes: 1000 }));
const byId = (n, id) => walk(n).find((x) => x.id === id);

test('retention: past the SIZE line the warning says how big the copies are and what the line is, and that nothing else is deleted', () => {
  const MB = 1024 * 1024;
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'done', own: null, backups: [ok('b1', { bytes: 30 * MB }), ok('b2', { bytes: 30 * MB })], rollback: null }, { lang });
    const line = byId(n, 'backup-retention');
    assert.ok(line, (lang + ': the warning is drawn'));
    assert.equal(line.attrs.dir, 'auto');
    const digits = (v) => Number(v).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1, useGrouping: false });
    assert.ok(line.textContent.includes(digits(60)), (lang + ': the size of the copies is in the line, in its own numerals'));
    assert.ok(line.textContent.includes(digits(48)), (lang + ': and the line itself'));
    assert.ok(line.textContent.length > 40, (lang + ': it is a sentence'));
  }
});

test('retention: under the size line there is no warning at all, however many copies there are', () => {
  const n = draw({ fold: 'done', own: null, backups: many(40), rollback: null });
  assert.ok(!byId(n, 'backup-retention'), 'forty small copies are under the line and are not a warning');
});

test('retention: every removal the store made is one line here, with when and how much it freed', () => {
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'done', own: null, backups: [ok('b1', { bytes: 1000 })], rollback: null,
      removals: [{ at: 1700000000000, reason: 'retention', freed: 2 * 1024 * 1024, removed: [{ id: 'old-1', bytes: 2 * 1024 * 1024 }], leftBytes: 1000 }] }, { lang });
    const lines = walk(n).filter((x) => x.id === 'backup-removed');
    assert.equal(lines.length, 1, (lang + ': one line per removal'));
    assert.ok(lines[0].textContent.length > 30, (lang + ': it is a sentence'));
    assert.equal(lines[0].attrs.dir, 'auto');
  }
});

test('retention: no removals means no removal line', () => {
  const n = draw({ fold: 'done', own: null, backups: [ok('b1', { bytes: 1000 })], rollback: null });
  assert.equal(walk(n).filter((x) => x.id === 'backup-removed').length, 0);
});

test('retention: each item has its own delete button, and the FIRST press only asks - it deletes nothing', () => {
  const asked = []; const confirmed = [];
  const n = draw({ fold: 'done', own: null, backups: [ok('b1', { bytes: 10 }), ok('b2', { bytes: 20 })], rollback: null },
    { onRemoveAsk: (id) => asked.push(id), onRemoveConfirm: (id) => confirmed.push(id) });
  const del = buttons(n).filter((b) => b.attrs['data-backup-remove']);
  assert.deepEqual(del.map((b) => b.attrs['data-backup-remove']), ['b1', 'b2'], 'one per item, naming its own backup');
  assert.ok(del.every((b) => b.disabled === false));
  del[0].handlers.click();
  assert.deepEqual(asked, ['b1']);
  assert.deepEqual(confirmed, [], 'nothing is confirmed by the first press');
});

test('retention: the second press is the only one that confirms, and the other button cancels', () => {
  const confirmed = []; let cancelled = 0;
  const n = draw({ fold: 'done', own: null, backups: [ok('b1', { bytes: 10 })], rollback: null, removeAsk: 'b1' },
    { removeAsk: 'b1', onRemoveConfirm: (id) => confirmed.push(id), onRemoveCancel: () => { cancelled += 1; } });
  assert.ok(texts(n).includes(shellT('ar', 'shell.backup.remove.ask')), 'the question is in words');
  const yes = buttons(n).find((b) => b.attrs['data-backup-remove-yes']);
  const no = buttons(n).find((b) => b.attrs['data-backup-remove-no']);
  assert.ok(yes && no, 'both answers are offered');
  yes.handlers.click();
  assert.deepEqual(confirmed, ['b1']);
  no.handlers.click();
  assert.equal(cancelled, 1);
});

test('retention: the backup that holds the way back is never offered for deletion, and the reason is in words', () => {
  const n = draw({ fold: 'done', own: 'b1', backups: [ok('b1', { bytes: 10 }), ok('b2', { bytes: 20 })], rollback: null });
  const del = buttons(n).filter((b) => b.attrs['data-backup-remove']);
  assert.deepEqual(del.map((b) => b.attrs['data-backup-remove']), ['b2'], 'only the other one is offered');
  assert.ok(texts(n).includes(shellT('ar', 'shell.backup.blocked.manifest-backup')), 'and the blocked reason is said');
});

test('retention: a damaged backup CAN be deleted, because keeping an unreadable copy protects nothing', () => {
  const damaged = { id: 'd1', kind: 'pre-fold', at: Date.UTC(2026, 11, 3, 8, 0), state: 'damaged', reason: 'checksum', restorable: false, counts: { snapshots: 0, restoreLog: 0 }, bytes: 900 };
  const n = draw({ fold: 'done', own: null, backups: [damaged], rollback: null });
  const del = buttons(n).filter((b) => b.attrs['data-backup-remove']);
  assert.deepEqual(del.map((b) => b.attrs['data-backup-remove']), ['d1']);
});

test('retention: a removal that happened is said as a removal, not as a failure', () => {
  for (const lang of ['ar', 'en']) {
    const n = draw({ fold: 'done', own: null, backups: [], rollback: null }, { lang, result: { state: 'removed' } });
    const line = byId(n, 'backup-result');
    assert.equal(line.textContent, shellT(lang, 'shell.backup.removed'));
    assert.match(line.className, /backup-good/);
  }
});

// ---- the retention rule itself (no database, no document) --------------------------------------------------------------------

test('retention rule: nothing to say under the size line, and an empty list says nothing', () => {
  const under = Array.from({ length: 40 }, (_, i) => ({ id: 'b' + i, bytes: 1000 }));
  assert.equal(retentionWarning(under), null);
  assert.equal(retentionWarning([]), null);
  assert.equal(retentionWarning(null), null);
});

test('retention rule: over the line it says how many copies there are, how big together, and how far over', () => {
  const MB = 1024 * 1024;
  const over = [{ id: 'a', bytes: 30 * MB }, { id: 'b', bytes: 30 * MB }];
  const w = retentionWarning(over);
  assert.ok(w);
  assert.equal(w.count, 2);
  assert.equal(w.bytes, 60 * MB);
  assert.equal(w.over, 60 * MB - RETENTION_LINE_BYTES);
});

test('retention rule: a copy with no readable size adds nothing to the total, and is still counted', () => {
  const MB = 1024 * 1024;
  const list = [{ id: 'a', bytes: undefined }, { id: 'b', bytes: 50 * MB }];
  const w = retentionWarning(list);
  assert.equal(w.count, 2);
  assert.equal(w.bytes, 50 * MB);
});

// ---- removeBackup: one backup at a time, by hand, and never the one the way back needs ----------------------------------------

const hashOf = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const textA = 'alpha content';
const hA = hashOf(textA);
const foldFixture = () => ({
  blobs: [{ id: hA, sha256: hA, text: textA, bytes: Buffer.byteLength(textA) }],
  snapshots: [{ id: 'step-1', stepId: 'step-1', at: 1111, order: 1, entries: [{ path: 'a.js', sha256: hA, bytes: 13, status: 'captured' }], written: null, deleted: null, created: null, kind: 'step', boundary: null, conversation: null, status: 'complete' }],
  journal: [],
  meta: [{ id: 'usage', bytes: 13, order: 1 }],
});
const rwLock = { mode: 'read-write' };
const tick = () => { let t = 10000; return () => { t += 1; return t; }; };
async function foldRig() {
  const target = memoryTarget();
  await target.transaction((tx) => tx.put('meta', { key: 'migration', value: JSON.stringify({ state: 'complete' }) }));
  const source = memorySource(foldFixture());
  const go = (extra = {}) => runFold({ source, target, hash: hashOf, lock: rwLock, cutover: async () => {}, now: tick(), ...extra });
  return { target, go };
}
// the names the moved tests use
const rig = foldRig;
const hash = hashOf;
const lock = rwLock;
const clock = tick;
const backupRows = async (target) => (await target.all('meta')).filter((r) => typeof r.key === 'string' && r.key.startsWith('backup:')).length;

test('removeBackup: the fold own copy is refused, because it is the way back to before the move', async () => {
  const r = await rig();
  const res = await r.go();
  assert.equal(res.state, 'done', JSON.stringify(res));
  const before = await listBackups({ target: r.target, hash });
  assert.equal(before.backups.length, 1);
  const id = before.backups[0].id;
  const out = await removeBackup({ target: r.target, hash, id, lock });
  assert.deepEqual([out.state, out.reason], ['refused', 'manifest-backup']);
  assert.equal(await backupRows(r.target), 1, 'nothing was deleted');
});

test('removeBackup: a safety copy can be removed, exactly one, and the rest stay', async () => {
  const r = await rig();
  await r.go();
  const first = (await listBackups({ target: r.target, hash })).backups[0];
  const restored = await restoreBackup({ target: r.target, hash, id: first.id, lock, now: clock() });
  assert.equal(restored.state, 'restored', JSON.stringify(restored));
  const view = await listBackups({ target: r.target, hash });
  assert.ok(view.backups.length >= 2, 'the restore left a safety copy next to the original');
  const safety = view.backups.find((b) => b.id !== first.id);
  const out = await removeBackup({ target: r.target, hash, id: safety.id, lock });
  assert.equal(out.state, 'removed', JSON.stringify(out));
  assert.equal(out.id, safety.id);
  const after = await listBackups({ target: r.target, hash });
  assert.equal(after.backups.length, view.backups.length - 1, 'exactly one row is gone');
  assert.ok(after.backups.some((b) => b.id === first.id), 'the other backup is still there');
});

test('removeBackup: an id that is not there is refused, not thrown', async () => {
  const r = await rig();
  await r.go();
  const out = await removeBackup({ target: r.target, hash, id: 'no-such-backup', lock });
  assert.deepEqual([out.state, out.reason], ['refused', 'no-such-backup']);
});

test('removeBackup: a reader may not remove anything, and nothing is touched', async () => {
  const r = await rig();
  await r.go();
  const view = await listBackups({ target: r.target, hash });
  const rowsBefore = await backupRows(r.target);
  const out = await removeBackup({ target: r.target, hash, id: view.backups[0].id, lock: { mode: 'read-only' } });
  assert.deepEqual([out.state, out.reason], ['refused', 'not-the-writer']);
  assert.equal(await backupRows(r.target), rowsBefore, 'a refused removal writes nothing');
});

test('nothing in the app deletes a backup by itself: listing and restoring leave the count where it was', async () => {
  const r = await rig();
  await r.go();
  const rowsAfterFold = await backupRows(r.target);
  await listBackups({ target: r.target, hash });
  await listBackups({ target: r.target, hash });
  assert.equal(await backupRows(r.target), rowsAfterFold, 'listing deletes nothing');
  const first = (await listBackups({ target: r.target, hash })).backups[0];
  await restoreBackup({ target: r.target, hash, id: first.id, lock, now: clock() });
  assert.ok(await backupRows(r.target) > rowsAfterFold, 'a restore ADDS a safety copy, it never removes one');
});
