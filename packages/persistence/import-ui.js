// @ts-check
// P8 slice 4: the import's face. This is the smallest honest first step: an entry point in the Files tab that shows a person what an
// older project would bring across, from the same plan object the run will use. The run itself is not here yet, and the panel says
// so in the same words a user reads, because a control that looks like it transfers and does not is worse than no control.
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
    body.appendChild(row(t('shell.import.previewOnly'), false));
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
  async function check() {
    if (!backupTick() || !backupTick().checked) { syncStart(); return 'refused-no-backup'; }
    const seen = plan;
    const fresh = planImport({ storage, now: options.now });
    const keys = Object.keys(seen.checksums);
    const sameKeys = keys.length === Object.keys(fresh.checksums).length && keys.every((k) => Object.prototype.hasOwnProperty.call(fresh.checksums, k));
    const sameValues = sameKeys && keys.every((k) => fresh.checksums[k] === seen.checksums[k]);
    if (sameValues) {
      // The plan the person saw is the plan that runs. Every key goes into the store, every key is read back and compared, and the
      // marker that lets the app read from there is written last, only if all of them matched.
      say(t('shell.import.running'), false);
      const store = typeof options.store === 'function' ? options.store() : options.store;
      const outcome = await runImport({ storage, store, plan: seen, now: options.now });
      if (outcome.ok) {
        say(t('shell.import.done'), false);
        const tick = backupTick();
        if (tick) { tick.checked = false; tick.disabled = true; }
        const start = startButton();
        if (start) start.disabled = true;
        return 'imported';
      }
      say(t('shell.import.runFailed'), true);
      return 'run-failed';
    }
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
    say(t('shell.import.match'), false);
    return 'match';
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
        el(doc, 'button', { id: 'import-start', type: 'button', class: 'pri import-start', text: t('shell.import.start'), onclick: check }),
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
  return { button, open, check, close: () => { if (panel) panel.style.display = 'none'; }, currentPlan: () => plan };
}
