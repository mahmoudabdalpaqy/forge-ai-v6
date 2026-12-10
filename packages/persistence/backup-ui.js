// @ts-check
// The Settings block for the backups of the step history: what exists, whether each one can be trusted, and the two things a person
// can do with them (restore one, go back to before the move). It draws what `listBackups` said and decides nothing: a button is
// enabled only when the model said `restorable` (or `rollback.offered`), and a button that is not enabled shows the reason in words
// next to it, never only as a greyed control. Every text line carries dir="auto", so Arabic reads right to left inside its own line
// while the page layout stays as it is (the page is left-to-right by standing decision).
import { copyTime } from './copy-status-ui.js';
import { BACKUP_REASONS } from './snapshot-fold.js';
import { BACKUP_LIMIT_BYTES } from './retention.js';

// Retention: the line is a SIZE, not a count (his decision through the reviewer, 2026-12-10). The store keeps itself under the line
// by removing the oldest copies, never the way back, and it records every removal, which this panel draws. The warning here is the
// case where the store is STILL over the line after that, which happens when the copies that remain are all protected: the person is
// told, and nothing else is deleted to satisfy a number.
export const RETENTION_LINE_BYTES = BACKUP_LIMIT_BYTES;
/** @param {Array<{ id?: string, bytes?: number }>|null|undefined} backups the list from listBackups
 *  @returns {{ count: number, bytes: number, over: number }|null} */
export function retentionWarning(backups) {
  const list = Array.isArray(backups) ? backups : [];
  let bytes = 0;
  for (const b of list) bytes += b && typeof b.bytes === 'number' && Number.isFinite(b.bytes) ? b.bytes : 0;
  if (bytes <= RETENTION_LINE_BYTES) return null;
  return { count: list.length, bytes, over: bytes - RETENTION_LINE_BYTES };
}

/** Every reason a restore can hand the panel. A new reason in the restore code fails tests/persistence/backup-ui.test.js until it is here and has a sentence. */
export const REFUSAL_REASONS = Object.values(BACKUP_REASONS.refused);
/** What a thrown restore means to a person: told apart where the cause is known, plain failure otherwise. @param {any} err */
export function refusalOf(err) {
  if (err && err.code === 'fold:already-running') return 'already-running';
  if (err && err.reason === 'write-failed') return 'write-failed';
  return 'failed';
}
/** A key that may not exist is a missing sentence, never a throw in the middle of drawing. */
function tryT(t, key) { try { const v = t(key); return typeof v === 'string' && v !== key ? v : null; } catch { return null; } }
/** One numeral system per language in this panel: Arabic-Indic digits in Arabic, Western in English. @param {string} lang @param {number} n */
const num = (lang, n) => Number(n).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', { maximumFractionDigits: 1, useGrouping: false });
/** @param {(k: string) => string} t @param {string} lang @param {number} bytes */
function sizeText(t, lang, bytes) {
  if (bytes >= 1048576) return `${num(lang, bytes / 1048576)} ${t('shell.backup.unit.mb')}`;
  if (bytes >= 1024) return `${num(lang, bytes / 1024)} ${t('shell.backup.unit.kb')}`;
  return `${num(lang, bytes)} ${t('shell.backup.unit.b')}`;
}
/** @param {string} lang @param {number} n */
function stepsLine(t, lang, n) {
  if (n === 0) return t('shell.backup.steps.zero');
  const form = lang === 'ar' ? (n === 1 ? 'one' : n === 2 ? 'two' : n >= 3 && n <= 10 ? 'few' : 'many') : (n === 1 ? 'one' : 'few');
  return t(`shell.backup.steps.${form}`, { n: num(lang, n) });
}
const KINDS = { 'pre-fold': 'shell.backup.kind.preFold', 'before-restore': 'shell.backup.kind.beforeRestore' };

/**
 * @param {{ doc: any, box: any, t: (key: string, params?: any) => string, lang: string,
 *   view: { fold: string, own?: string|null, backups: any[], removals?: any[], rollback: any } | null, canWrite?: boolean, busy?: boolean,
 *   result?: { state: 'restored'|'refused'|'removed', reason?: string } | null,
 *   onRestore?: (id: string) => void, onRollback?: () => void, foldRefusal?: { reason: string, stores?: string[] } | null, onKeepUnknown?: () => void,
 *   removeAsk?: string | null, onRemoveAsk?: (id: string) => void, onRemoveConfirm?: (id: string) => void, onRemoveCancel?: () => void }} options
 * @returns {any}
 */
export function renderBackupPanel(options) {
  const { doc, box, t, lang, view } = options;
  if (!doc || !box || !view) return null;
  const canWrite = options.canWrite !== false;
  const node = doc.createElement('div');
  node.id = 'backup-panel';
  node.className = 'backup-panel';
  const line = (cls, text, id) => {
    const el = doc.createElement('div');
    el.className = cls;
    el.textContent = text;
    if (typeof el.setAttribute === 'function') el.setAttribute('dir', 'auto');
    if (id) el.id = id;
    return el;
  };
  const button = (label, enabled, attrs, onClick) => {
    const el = doc.createElement('button');
    el.textContent = label;
    if (typeof el.setAttribute === 'function') { el.setAttribute('type', 'button'); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); }
    if (!enabled || options.busy) { el.disabled = true; if (typeof el.setAttribute === 'function') el.setAttribute('disabled', 'disabled'); }
    else if (typeof onClick === 'function' && typeof el.addEventListener === 'function') el.addEventListener('click', onClick);
    return el;
  };
  /** The one manual delete, per item: a first press asks, a second confirms, and the fold's own copy is never offered. */
  const removeArea = (item, b) => {
    // A move in progress offers nothing to press: the engine would refuse a delete then, so the panel does not pretend otherwise.
    const mayRemove = canWrite && view.fold !== 'running';
    if (view.own && view.own === b.id) { item.appendChild(line('backup-item-reason', t('shell.backup.blocked.manifest-backup'))); return; }
    if (options.removeAsk && options.removeAsk === b.id) {
      item.appendChild(line('backup-item-reason', t('shell.backup.remove.ask')));
      item.appendChild(button(t('shell.backup.remove.yes'), mayRemove, { 'data-backup-remove-yes': b.id }, () => options.onRemoveConfirm && options.onRemoveConfirm(b.id)));
      item.appendChild(button(t('shell.backup.remove.no'), true, { 'data-backup-remove-no': b.id }, () => options.onRemoveCancel && options.onRemoveCancel()));
      return;
    }
    item.appendChild(button(t('shell.backup.remove'), mayRemove, { 'data-backup-remove': b.id }, () => options.onRemoveAsk && options.onRemoveAsk(b.id)));
  };
  node.appendChild(line('backup-title', t('shell.backup.title')));
  if (view.backups.length) {
    const total = view.backups.reduce((sum, b) => sum + (typeof b.bytes === 'number' ? b.bytes : 0), 0);
    node.appendChild(line('backup-total', t('shell.backup.total', { n: num(lang, view.backups.length), size: sizeText(t, lang, total) })));
    // The store keeps itself under the size line and records what it removed. What this line says is the case the rule cannot fix:
    // the copies that are left are the protected ones, so the store is still over the line and the person should know.
    const warn = retentionWarning(view.backups);
    if (warn) node.appendChild(line('backup-warning', t('shell.backup.retention.warn', { n: num(lang, warn.count), size: sizeText(t, lang, warn.bytes), line: sizeText(t, lang, RETENTION_LINE_BYTES) }), 'backup-retention'));
    // A removal is never silent: each one the store made is one line here, newest first, saying when and how much it freed.
    const removals = Array.isArray(view.removals) ? view.removals.slice(-3).reverse() : [];
    for (const e of removals) {
      const when = copyTime(e.at, lang);
      const freed = sizeText(t, lang, typeof e.freed === 'number' ? e.freed : 0);
      const ids = Array.isArray(e.removed) ? e.removed.length : 0;
      node.appendChild(line('backup-removed', t('shell.backup.retention.removed', { when: when || '', n: num(lang, ids), size: freed }), 'backup-removed'));
    }
  }
  if (view.fold === 'running') node.appendChild(line('backup-note', t('shell.backup.blocked.fold-running'), 'backup-running'));
  if (!view.backups.length) node.appendChild(line('backup-line', t('shell.backup.empty'), 'backup-empty'));
  for (const b of view.backups) {
    const item = doc.createElement('div');
    item.className = 'backup-item';
    if (typeof item.setAttribute === 'function') { item.setAttribute('data-backup-id', b.id); item.setAttribute('data-state', b.state); }
    node.appendChild(item);
    item.appendChild(line('backup-item-title', t(KINDS[b.kind] || 'shell.backup.kind.other')));
    const when = copyTime(b.at, lang);
    const steps = b.state === 'ok' ? stepsLine(t, lang, b.counts ? b.counts.snapshots : 0) : '';
    item.appendChild(line('backup-item-meta', when && steps ? `${when} - ${steps}` : (when || steps)));
    if (b.state !== 'ok') {
      item.appendChild(line('backup-item-state backup-bad', t('shell.backup.state.bad')));
      item.appendChild(line('backup-item-reason', t(`shell.backup.reason.${b.reason || 'unreadable'}`)));
      // A damaged backup can go: it is unreadable, and keeping it protects nothing.
      removeArea(item, b);
      continue;
    }
    item.appendChild(line('backup-item-state backup-good', t('shell.backup.state.ok')));
    const can = !!b.restorable && canWrite;
    item.appendChild(button(t('shell.backup.restore'), can, { 'data-backup-restore': b.id }, () => options.onRestore && options.onRestore(b.id)));
    if (!can) {
      const why = !canWrite && b.restorable ? 'not-the-writer' : (b.why || 'not-restorable');
      // The same lookup the refused card uses: a reason with no blocked-line falls to its refused-line, then to the plain one. Never a throw.
      item.appendChild(line('backup-item-reason', tryT(t, `shell.backup.blocked.${why}`) || tryT(t, `shell.backup.refused.${why}`) || t('shell.backup.blocked.not-restorable')));
    }
    removeArea(item, b);
  }
  if (view.fold === 'done') {
    const section = doc.createElement('div');
    section.className = 'backup-rollback';
    if (typeof section.setAttribute === 'function') section.setAttribute('data-backup-rollback', view.rollback ? 'offered' : 'unavailable');
    section.appendChild(line('backup-item-title', t('shell.backup.rollback.title')));
    section.appendChild(line('backup-warning', t('shell.backup.rollback.warn')));
    const can = !!view.rollback && canWrite;
    section.appendChild(button(t('shell.backup.rollback.button'), can, { 'data-backup-rollback-go': '1' }, () => options.onRollback && options.onRollback()));
    if (!can) section.appendChild(line('backup-item-reason', t(!canWrite && view.rollback ? 'shell.backup.blocked.not-the-writer' : 'shell.backup.rollback.gone')));
    node.appendChild(section);
  }
  const fr = options.foldRefusal;
  if (fr && fr.reason === 'unknown-store' && Array.isArray(fr.stores) && fr.stores.length) {
    const section = doc.createElement('div');
    section.className = 'backup-unknown';
    if (typeof section.setAttribute === 'function') section.setAttribute('data-fold-refusal', 'unknown-store');
    // Store names are Latin and come from the database, so each is isolated: they read left to right inside an Arabic sentence.
    const names = fr.stores.map((n) => `\u2068${String(n)}\u2069`).join(lang === 'ar' ? '، ' : ', ');
    section.appendChild(line('backup-warning', t('shell.backup.unknown.found', { stores: names })));
    section.appendChild(line('backup-line', t('shell.backup.unknown.nothing')));
    section.appendChild(line('backup-line', t('shell.backup.unknown.choice')));
    const can = canWrite;
    section.appendChild(button(t('shell.backup.unknown.button'), can, { 'data-fold-keep-unknown': '1' }, () => options.onKeepUnknown && options.onKeepUnknown()));
    if (!can) section.appendChild(line('backup-item-reason', t('shell.backup.blocked.not-the-writer')));
    node.appendChild(section);
  }
  const result = options.result;
  if (result) {
    const own = tryT(t, `shell.backup.refused.${result.reason}`) || tryT(t, `shell.backup.blocked.${result.reason}`);
    const text = result.state === 'restored' ? t('shell.backup.done') : result.state === 'removed' ? t('shell.backup.removed') : t('shell.backup.refused', { why: own || t('shell.backup.refused.failed') });
    node.appendChild(line(`backup-result ${result.state === 'restored' || result.state === 'removed' ? 'backup-good' : 'backup-bad'}`, text, 'backup-result'));
  }
  box.appendChild(node);
  return node;
}
