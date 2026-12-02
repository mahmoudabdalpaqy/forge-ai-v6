// @ts-check
// A status line in Settings, and nothing else: whether a verified copy of the project exists, when it was taken, and that it is what
// brings the project back if the browser's own copy goes missing. There is no control here because there is nothing to choose: the
// project is read from one place, and the saved copy sits behind it. A control that only displayed would be a lie about a choice.

/**
 * The time of a copy, written for a person. English is a written date, "2 December 2026, 8:28 pm", because 02/12/2026 is February
 * 12 to half its readers; Arabic keeps its own short form.
 * @param {any} at
 * @param {string} lang
 * @param {string} [timeZone]
 */
export function copyTime(at, lang, timeZone) {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const tz = timeZone ? { timeZone } : {};
  try {
    if (lang === 'ar') return d.toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short', ...tz });
    const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', ...tz });
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, ...tz }).replace(/\s+/g, ' ').toLowerCase();
    return `${day}, ${time}`;
  } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
}

/**
 * @param {{ doc: any, box: any, t: (key: string, params?: any) => string, lang: string, status: { verified: boolean, at?: any, reason?: string } | null, restore?: { kind: string, at?: any } | null }} options
 * @returns {any} the node added, or null when there is nothing true to say
 */
/** Reasons that say the project is ahead of an intact saved copy, not that the saved copy failed a check. */
const BEHIND = ['marker-stale', 'raw-has-new-key', 'raw-has-family-key'];

export function renderCopyStatus(options) {
  const { doc, box, t, lang, status, restore } = options;
  if (!doc || !box || (!status && !restore)) return null;
  const node = doc.createElement('div');
  node.id = 'copy-status';
  node.className = 'copy-status';
  const title = doc.createElement('div');
  title.className = 'copy-status-title';
  title.textContent = t('shell.copy.title');
  const line = doc.createElement('div');
  line.id = 'copy-status-line';
  line.className = 'copy-status-line';
  // A copy that is there and left alone is a different sentence from one that could not be verified: the first is a decision the
  // page made to protect work, the second is a failure, and a person should not have to guess which one they are looking at.
  if (status) {
    if (status.verified) line.textContent = t('shell.copy.ok', { time: copyTime(status.at, lang) });
    else line.textContent = status.reason === 'raw-partial' ? t('shell.copy.partial') : BEHIND.includes(status.reason) ? t('shell.copy.behind') : t('shell.copy.bad');
  }
  node.appendChild(title);
  if (status) node.appendChild(line);
  // Where the last restore of this session came from, in plain words, so the person is never left guessing which copy they are on.
  if (restore && (restore.kind === 'app' || restore.kind === 'saved' || restore.kind === 'app-late')) {
    const source = doc.createElement('div');
    source.id = 'copy-status-source';
    source.className = 'copy-status-line';
    const when = copyTime(restore.at, lang);
    source.textContent = restore.kind === 'app-late' ? t(when ? 'shell.copy.source.late' : 'shell.copy.source.lateNoTime', { time: when }) : restore.kind === 'app' ? (when ? t('shell.copy.source.app', { time: when }) : t('shell.copy.source.appNoTime')) : t('shell.copy.source.saved', { time: when });
    node.appendChild(source);
  }
  box.appendChild(node);
  return node;
}
