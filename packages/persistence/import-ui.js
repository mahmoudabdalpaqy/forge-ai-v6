// @ts-check
// P8 slice 4: the import's face. An entry point in the Files tab that shows a person what an older project would bring across, from
// the same plan object the run applies, and a start control that runs it. The run COPIES the carried items into the saved copy; it
// does not move or rewrite the project, and every line the panel says about the outcome is chosen from what the run returned.
//
// Everything it shows comes from planImport, so the preview cannot drift from the plan the run will apply: there is one plan and
// this draws it.
import { planImport } from './import-v5.js';
import { runImport } from './import-run.js';

const el = (doc, tag, props = {}, kids = []) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') e.textContent = String(v);
    else if (k === 'style') e.style.cssText = String(v);
    else if (k.slice(0, 2) === 'on' && typeof v === 'function') e[k] = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids) e.appendChild(c);
  return e;
};

/**
 * Mount the entry point into the Files tab and return a handle for probes and for the run to extend later.
 * @param {{ doc: any, storage: any, t: (key: string, params?: any) => string, lang: string, now?: number, store?: any }} options
 */
export function mountImportEntry(options) {
  const { doc, storage, t, lang } = options;
  if (!doc || typeof doc.createElement !== 'function') throw new Error('import-ui: a document is required');
  const host = doc.getElementById('t-code') || doc.getElementById('files');
  if (!host) throw new Error('import-ui: the Files tab is not in the page');

  let panel = null;
  let plan = null;

  // Arabic counts by form, not by a fixed phrase: zero takes no numeral, 3-10 the plural, 11-99 the singular accusative. The table
  // holds all five forms in both languages, so this only picks one; it never writes a number into a sentence that does not fit it.
  const formOf = (n) => {
    const v = Math.abs(Number(n) || 0);
    if (v === 0) return 'zero';
    if (v === 1) return 'one';
    if (v === 2) return 'two';
    const rest = v % 100;
    return rest >= 3 && rest <= 10 ? 'few' : 'many';
  };
  // Written out as whole keys, not built from a base and a suffix: the shell's own scan (tests/tool-runtime/shell-strings.test.js)
  // reads the table for keys that no file names, and a key assembled at run time reads as one nobody draws.
  const COUNT_KEYS = Object.freeze({
    moves: { zero: 'shell.import.moves.zero', one: 'shell.import.moves.one', two: 'shell.import.moves.two', few: 'shell.import.moves.few', many: 'shell.import.moves.many' },
    refused: { zero: 'shell.import.refused.zero', one: 'shell.import.refused.one', two: 'shell.import.refused.two', few: 'shell.import.refused.few', many: 'shell.import.refused.many' },
    absent: { zero: 'shell.import.absent.zero', one: 'shell.import.absent.one', two: 'shell.import.absent.two', few: 'shell.import.absent.few', many: 'shell.import.absent.many' },
  });
  const countLine = (row, n) => t(COUNT_KEYS[row][formOf(n)], { n });
  // Outcome lines by count, whole keys for the same reason as above. Zero never reaches either: a run that wrote nothing is a different
  // sentence, and a finished run has at least one item.
  const DONE_KEYS = Object.freeze({ one: 'shell.import.done.one', two: 'shell.import.done.two', few: 'shell.import.done.few', many: 'shell.import.done.many' });
  const STOPPED_KEYS = Object.freeze({ one: 'shell.import.stopped.one', two: 'shell.import.stopped.two', few: 'shell.import.stopped.few', many: 'shell.import.stopped.many' });

  function drawPreview() {
    // The plan is read fresh every time the panel opens, so what is drawn is what is in this browser now.
    plan = planImport({ storage, now: options.now });
    const body = doc.getElementById('import-body');
    if (!body) return plan;
    body.textContent = '';
    const row = (text, strong) => el(doc, 'div', { class: strong ? 'import-row strong' : 'import-row', text });
    body.appendChild(row(countLine('moves', plan.totals.carried), true));
    body.appendChild(row(countLine('refused', plan.totals.refused), plan.totals.refused > 0));
    body.appendChild(row(countLine('absent', plan.totals.notMigrated), false));
    for (const refused of plan.refused.slice(0, 5)) body.appendChild(row(`- ${refused.key}: ${refused.reason}`, false));
    body.appendChild(row(t('shell.import.copyNote'), false));
    return plan;
  }

  // The backup path, and the check that runs before anything is applied. Both are here rather than behind the start control
  // because the whole point of the staging and rollback work is that a person has a way back, and a way back they cannot find
  // before they press the button is not one.
  const backupTick = () => doc.getElementById('import-backup');
  const startButton = () => doc.getElementById('import-start');
  const statusLine = () => doc.getElementById('import-status');

  function say(text, bad) {
    const box = statusLine();
    if (!box) return;
    box.textContent = String(text);
    box.className = bad ? 'import-status bad' : 'import-status';
    box.setAttribute('role', bad ? 'alert' : 'status');
  }

  // The backup has to cover the thing at risk. The app's export writes the generated files, which is not what this panel moves: what
  // moves is the carried keys. So the panel writes its own file, holding every carried key's raw text exactly as it was read, and the
  // tick follows that file having been taken rather than a promise that something somewhere was copied.
  function takeBackup() {
    const keys = {};
    for (const item of (plan && plan.carried) || []) {
      try { const raw = storage.getItem(item.key); if (raw !== null && raw !== undefined) keys[item.key] = String(raw); } catch { /* a key that cannot be read is not in the copy */ }
    }
    const payload = JSON.stringify({ app: 'forge', kind: 'import-backup', at: new Date().toISOString(), keys, checksums: (plan && plan.checksums) || {} }, null, 2);
    const blob = new doc.defaultView.Blob([payload], { type: 'application/json' });
    const url = doc.defaultView.URL.createObjectURL(blob);
    const a = el(doc, 'a', { href: url, download: `forge-keys-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json` });
    doc.body.appendChild(a);
    a.click();
    a.remove();
    try { doc.defaultView.URL.revokeObjectURL(url); } catch { /* nothing to revoke */ }
    const tick = backupTick();
    if (tick) { tick.disabled = false; tick.checked = true; }
    syncStart();
    say(t('shell.import.backupTaken'), false);
  }

  function syncStart() {
    const ticked = !!(backupTick() && backupTick().checked);
    const start = startButton();
    if (start) start.disabled = !ticked;
    say(ticked ? t('shell.import.start.ready') : t('shell.import.start.needBackup'), false);
  }

  // The run itself, minus the write. It re-reads the source and compares it with the plan the person actually saw: a source that
  // changed between the preview and the press is refused, because applying a stale plan is exactly the case the checksums exist for.
  function check(quiet) {
    if (!backupTick() || !backupTick().checked) { syncStart(); return 'refused-no-backup'; }
    const seen = plan;
    const fresh = planImport({ storage, now: options.now });
    const keys = Object.keys(seen.checksums);
    const sameKeys = keys.length === Object.keys(fresh.checksums).length && keys.every((k) => Object.prototype.hasOwnProperty.call(fresh.checksums, k));
    const sameValues = sameKeys && keys.every((k) => fresh.checksums[k] === seen.checksums[k]);
    if (!sameValues) {
      // The screen and the state have to agree: redraw from the source as it is now, then say why the old plan was not applied. The
      // tick is cleared with it, because the copy that was taken belongs to the plan that no longer holds.
      drawPreview();
      const tick = backupTick();
      if (tick) { tick.checked = false; tick.disabled = true; }
      const start = startButton();
      if (start) start.disabled = true;
      say(t('shell.import.stale'), true);
      return 'stale';
    }
    if (!quiet) say(t('shell.import.start.ready'), false);
    return 'match';
  }

  const closeConfirmation = () => {
    const tick = backupTick();
    if (tick) { tick.checked = false; tick.disabled = true; }
    const start = startButton();
    if (start) start.disabled = true;
  };

  let running = false;
  // The run. Every sentence it says afterwards is picked from what runImport returned, so it cannot claim more than was written: a
  // run that stopped part way says how many items it did write, and one that wrote nothing says that.
  async function start() {
    if (running) return 'running';
    const gate = check(true);
    if (gate !== 'match') return gate;
    const seen = plan;
    running = true;
    const startBtn = startButton();
    if (startBtn) startBtn.disabled = true;
    say(t('shell.import.running'), false);
    let result;
    try {
      const store = typeof options.store === 'function' ? options.store() : options.store;
      result = await runImport({ storage, store, plan: seen, now: options.now });
    } catch {
      result = { ok: false, reason: 'threw', written: 0, keys: [] };
    }
    running = false;
    closeConfirmation();
    const total = seen.carried.length;
    const n = Number(result.written) || 0;
    if (result.ok) {
      const line = t(DONE_KEYS[formOf(n)], { n });
      say(result.markerInStore === false ? `${line} ${t('shell.import.done.noRecord')}` : line, result.markerInStore === false);
      return 'done';
    }
    if (result.reason === 'source-changed' && n === 0) { drawPreview(); say(t('shell.import.stale'), true); return 'stale'; }
    if (n === 0) { say(t(result.reason === 'store-unavailable' ? 'shell.import.unavailable' : 'shell.import.nothingWritten'), true); return 'failed'; }
    if (n >= total) { say(t('shell.import.unmarked'), true); return 'unmarked'; }
    say(t(STOPPED_KEYS[formOf(n)], { n, m: total }), true);
    return 'stopped';
  }

  function open() {
    if (panel) {
      panel.style.display = 'block';
      drawPreview();
      // A backup is confirmed per attempt: a tick left over from last time is not a copy taken for this one.
      if (backupTick()) backupTick().checked = false;
      syncStart();
      return plan;
    }
    panel = el(doc, 'div', { id: 'import-panel', dir: lang === 'ar' ? 'rtl' : 'ltr', role: 'dialog', 'aria-label': t('shell.import.title') });
    const card = el(doc, 'div', { id: 'import-card' }, [
      el(doc, 'h3', { id: 'import-title', text: t('shell.import.title') }),
      el(doc, 'div', { id: 'import-body' }),
      el(doc, 'div', { class: 'import-backup' }, [
        el(doc, 'label', { class: 'import-tick', for: 'import-backup' }, [
          el(doc, 'input', { id: 'import-backup', type: 'checkbox', disabled: 'disabled', onchange: syncStart }),
          el(doc, 'span', { text: t('shell.import.backupTick') }),
        ]),
        el(doc, 'button', { id: 'import-export', type: 'button', class: 'import-export', text: t('shell.import.export'), onclick: takeBackup }),
      ]),
      el(doc, 'div', { id: 'import-status', class: 'import-status', role: 'status' }),
      el(doc, 'div', { class: 'import-actions' }, [
        el(doc, 'button', { id: 'import-start', type: 'button', class: 'pri import-start', text: t('shell.import.start'), onclick: start }),
        el(doc, 'button', { id: 'import-close', type: 'button', class: 'import-close', text: t('shell.import.close'), onclick: () => { if (panel) panel.style.display = 'none'; } }),
      ]),
    ]);
    panel.appendChild(card);
    doc.body.appendChild(panel);
    drawPreview();
    syncStart();
    return plan;
  }

  const button = el(doc, 'button', { id: 'import-entry', type: 'button', class: 'import-entry', text: t('shell.import.entry'), onclick: open });
  host.insertBefore(button, host.firstChild);
  return { button, open, check, start, close: () => { if (panel) panel.style.display = 'none'; }, currentPlan: () => plan };
}
