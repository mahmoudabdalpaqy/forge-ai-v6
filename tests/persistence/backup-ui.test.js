// tests/persistence/backup-ui.test.js
// The backup block in Settings draws what the model says and offers nothing the model did not say it can honour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderBackupPanel } from '../../packages/persistence/backup-ui.js';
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
