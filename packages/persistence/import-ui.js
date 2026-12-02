// @ts-check
// P8 slice 4: the import's face. This is the smallest honest first step: an entry point in the Files tab that shows a person what an
// older project would bring across, from the same plan object the run will use. The run itself is not here yet, and the panel says
// so in the same words a user reads, because a control that looks like it transfers and does not is worse than no control.
//
// Everything it shows comes from planImport, so the preview cannot drift from the plan the run will apply: there is one plan and
// this draws it.
import { planImport } from './import-v5.js';

const el = (doc, tag, props = {}, kids = []) => {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') e.textContent = String(v);
    else if (k === 'style') e.style.cssText = String(v);
    else if (k === 'onclick') e.onclick = v;
    else e.setAttribute(k, String(v));
  }
  for (const c of kids) e.appendChild(c);
  return e;
};

/**
 * Mount the entry point into the Files tab and return a handle for probes and for the run to extend later.
 * @param {{ doc: any, storage: any, t: (key: string, params?: any) => string, lang: string, now?: number }} options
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

  function open() {
    if (panel) { panel.style.display = 'block'; drawPreview(); return plan; }
    panel = el(doc, 'div', { id: 'import-panel', dir: lang === 'ar' ? 'rtl' : 'ltr', role: 'dialog', 'aria-label': t('shell.import.title') });
    const card = el(doc, 'div', { id: 'import-card' }, [
      el(doc, 'h3', { id: 'import-title', text: t('shell.import.title') }),
      el(doc, 'div', { id: 'import-body' }),
      el(doc, 'button', { id: 'import-close', class: 'pri', type: 'button', text: t('shell.import.close'), onclick: () => { if (panel) panel.style.display = 'none'; } }),
    ]);
    panel.appendChild(card);
    doc.body.appendChild(panel);
    drawPreview();
    return plan;
  }

  const button = el(doc, 'button', { id: 'import-entry', type: 'button', class: 'import-entry', text: t('shell.import.entry'), onclick: open });
  host.insertBefore(button, host.firstChild);
  return { button, open, close: () => { if (panel) panel.style.display = 'none'; }, currentPlan: () => plan };
}
