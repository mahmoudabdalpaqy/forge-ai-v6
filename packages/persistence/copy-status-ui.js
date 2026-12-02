// @ts-check
// A status line in Settings, and nothing else: whether a verified copy of the project exists, when it was taken, and that it is what
// brings the project back if the browser's own copy goes missing. There is no control here because there is nothing to choose: the
// project is read from one place, and the saved copy sits behind it. A control that only displayed would be a lie about a choice.

/**
 * @param {any} at
 * @param {string} lang
 */
export function copyTime(at, lang) {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  try { return d.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }); } catch { return d.toISOString().slice(0, 16).replace('T', ' '); }
}

/**
 * @param {{ doc: any, box: any, t: (key: string, params?: any) => string, lang: string, status: { verified: boolean, at?: any } | null }} options
 * @returns {any} the node added, or null when there is nothing true to say
 */
export function renderCopyStatus(options) {
  const { doc, box, t, lang, status } = options;
  if (!doc || !box || !status) return null;
  const node = doc.createElement('div');
  node.id = 'copy-status';
  node.className = 'copy-status';
  const title = doc.createElement('div');
  title.className = 'copy-status-title';
  title.textContent = t('shell.copy.title');
  const line = doc.createElement('div');
  line.id = 'copy-status-line';
  line.className = 'copy-status-line';
  line.textContent = status.verified ? t('shell.copy.ok', { time: copyTime(status.at, lang) }) : t('shell.copy.bad');
  node.appendChild(title);
  node.appendChild(line);
  box.appendChild(node);
  return node;
}
