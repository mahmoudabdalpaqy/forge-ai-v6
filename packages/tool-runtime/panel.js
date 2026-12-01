// P7 slice 10(d): the tool panel. It draws from the string table and from the records the runtime keeps - it decides nothing.
// Every value goes in through textContent: a tool description, a host name and a provider name are untrusted text, and this
// module never hands one to an HTML parser. Nothing here reads the network, runs a tool, or writes to storage.

import { t, readLang, direction } from './strings.js';

/** @param {any} doc @param {string} tag @param {string} [text] */
function el(doc, tag, text) {
  const node = doc.createElement(tag);
  if (typeof text === 'string') node.textContent = text;
  return node;
}

/**
 * Render the panel into `root`. Returns the counts it drew, so a caller can assert on what was shown without reading the DOM.
 * @param {{doc?: any, root: any, lang?: string, store?: any, records?: any[], plan?: any, attempts?: any[], enabled?: Function}} input
 */
export function renderPanel(input) {
  const i = /** @type {any} */ (input || {});
  const doc = i.doc || (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
  if (!doc) throw new Error('panel: a document is required');
  const root = i.root;
  if (!root || typeof root.appendChild !== 'function') throw new Error('panel: a root element is required');
  const lang = i.lang || readLang(i.store);
  const records = Array.isArray(i.records) ? i.records : [];
  const enabledOf = typeof i.enabled === 'function' ? i.enabled : (r) => (r && r.enabled !== false);
  const enabledCount = records.filter((r) => enabledOf(r)).length;

  root.setAttribute('dir', direction(lang));
  root.setAttribute('lang', lang);
  if (typeof root.replaceChildren === 'function') root.replaceChildren();
  else root.textContent = '';

  root.appendChild(el(doc, 'h2', t(lang, 'panel.title')));
  root.appendChild(el(doc, 'p', t(lang, 'panel.enabled', { enabled: enabledCount, total: records.length })));

  const list = el(doc, 'ul');
  for (const r of records) {
    const item = el(doc, 'li');
    item.appendChild(el(doc, 'span', String(r.id)));
    item.appendChild(el(doc, 'span', t(lang, r.tier === 'imported' ? 'panel.tier.imported' : 'panel.tier.builtin')));
    item.appendChild(el(doc, 'span', t(lang, `panel.risk.${r.risk}`)));
    const hosts = r.egress && r.egress.needs && Array.isArray(r.egress.hosts) ? r.egress.hosts : [];
    item.appendChild(el(doc, 'span', hosts.length ? t(lang, 'panel.network.hosts', { hosts: hosts.join(', ') }) : t(lang, 'panel.network.none')));
    list.appendChild(item);
  }
  root.appendChild(list);

  // What was sent: the record from 10(c), never a recomputation.
  const plan = i.plan || null;
  if (plan) {
    const sent = el(doc, 'section');
    sent.appendChild(el(doc, 'h3', t(lang, 'panel.whatWasSent')));
    sent.appendChild(el(doc, 'p', t(lang, 'panel.sentCount', { count: (plan.described || []).length })));
    const dropped = el(doc, 'ul');
    for (const d of plan.dropped || []) {
      const reason = d.reason === 'over-budget' ? 'panel.notSent.budget'
        : d.reason === 'over-limit' ? 'panel.notSent.limit'
          : 'panel.notSent.notRelevant';
      dropped.appendChild(el(doc, 'li', t(lang, reason, { max: plan.max })));
    }
    sent.appendChild(dropped);
    root.appendChild(sent);
  }

  const attempts = Array.isArray(i.attempts) ? i.attempts : null;
  if (attempts) {
    const box = el(doc, 'section');
    box.appendChild(el(doc, 'h3', t(lang, 'panel.attempts')));
    const list2 = el(doc, 'ul');
    for (const a of attempts) {
      list2.appendChild(el(doc, 'li', `${String(a.host || '')} - ${t(lang, a.decision === 'allowed' ? 'panel.attempt.allowed' : 'panel.attempt.denied')}`));
    }
    box.appendChild(list2);
    root.appendChild(box);
  }

  return Object.freeze({ lang, dir: direction(lang), enabled: enabledCount, total: records.length });
}

/** The panel's text, as a reader would see it: what a test compares and what a screenshot would show. */
export function panelText(input) {
  const lines = [];
  const walk = (node) => {
    if (!node) return;
    if (typeof node.textContent === 'string' && node.textContent && (!node.children || node.children.length === 0)) lines.push(node.textContent);
    for (const child of node.children || []) walk(child);
  };
  walk(input.root);
  return lines;
}
