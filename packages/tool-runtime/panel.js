// P7 slice 10(d): the tool panel. It draws from the string table and from the records the runtime keeps - it decides nothing.
// Every value goes in through textContent: a tool description, a host name and a provider name are untrusted text, and this
// module never hands one to an HTML parser. Nothing here reads the network, runs a tool, or writes to storage.

import { t, readLang, direction } from './strings.js';
import { toolLabel } from './labels.js';

/** @param {any} doc @param {string} tag @param {string} [text] */
function el(doc, tag, text) {
  const node = doc.createElement(tag);
  if (typeof text === 'string') node.textContent = text;
  return node;
}

/**
 * Render the panel into `root`. Returns the counts it drew, so a caller can assert on what was shown without reading the DOM.
 * @param {{doc?: any, root: any, lang?: string, store?: any, records?: any[], plan?: any, attempts?: any[], enabled?: Function, fixloop?: {lines?: string[], offer?: string|null, offerLabel?: string, live?: string|null, onRun?: Function}, snapshots?: {title?: string, stepLabel?: string, actions?: Array<{scope: string, label: string}>, outcome?: string[], tone?: string, undo?: {visible: boolean, label?: string}|null, onRestore?: Function, onUndo?: Function}}} input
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
    // The row's name is the Arabic label (labels.js); the id stays on the row as a title and a data attribute, so the Latin
    // name the docs and the chat use is still one hover or one selector away.
    const name = el(doc, 'span', toolLabel(String(r.id), lang));
    name.setAttribute('data-tool-id', String(r.id));
    name.setAttribute('title', String(r.id));
    item.appendChild(name);
    // The origin a producer actually writes (manifest.js sets 'imported' on every accepted manifest record); a record with no
    // origin is one of the app's own.
    item.appendChild(el(doc, 'span', t(lang, r.origin === 'imported' ? 'panel.tier.imported' : 'panel.tier.builtin')));
    // A risk the vocabulary does not know is shown as it is rather than throwing halfway through the panel: a half-drawn panel is
    // worse than one row that says something unexpected.
    const riskKey = `panel.risk.${r.risk}`;
    let riskLabel;
    try { riskLabel = t(lang, riskKey); } catch { riskLabel = String(r.risk); }
    item.appendChild(el(doc, 'span', riskLabel));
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
      // Each dropped line names the tool: "no room left" fifteen times tells a reader nothing about WHICH tools were left out.
      dropped.appendChild(el(doc, 'li', t(lang, reason, { id: String(d.id), max: plan.max })));
    }
    sent.appendChild(dropped);
    root.appendChild(sent);
  }

  const attempts = Array.isArray(i.attempts) ? i.attempts : null;
  // An empty trail is not news: a box that says "Network attempts" and then shows nothing is noise on a phone screen.
  if (attempts && attempts.length) {
    const box = el(doc, 'section');
    box.appendChild(el(doc, 'h3', t(lang, 'panel.attempts')));
    const list2 = el(doc, 'ul');
    for (const a of attempts) {
      list2.appendChild(el(doc, 'li', `${String(a.host || '')} - ${t(lang, a.decision === 'allowed' ? 'panel.attempt.allowed' : 'panel.attempt.denied')}`));
    }
    box.appendChild(list2);
    root.appendChild(box);
  }

  // The fix loop's own run, as lines it already produced (packages/fixloop/counter.js builds them from the string table). The
  // panel draws what it is handed: it does not decide why a loop stopped, and it never re-derives what changed on disk.
  const fixloop = i.fixloop || null;
  const offerText = fixloop && typeof fixloop.offer === 'string' && fixloop.offer ? fixloop.offer : null;
  const lines = fixloop && Array.isArray(fixloop.lines) ? fixloop.lines : [];
  // What the run is doing right now. It is drawn only while the run says so: the page clears it the moment the run stops.
  const liveText = fixloop && typeof fixloop.live === 'string' && fixloop.live ? fixloop.live : null;
  if (offerText || lines.length || liveText) {
    const box = el(doc, 'section');
    box.appendChild(el(doc, 'h3', t(lang, 'fixloop.title')));
    // The offer is the question and ONE button. Pressing it is the only way a run starts: the panel never calls onRun itself.
    if (offerText) {
      // The question is its own element so a reader (and panelText) sees it even though the button sits beside it.
      const ask = el(doc, 'p');
      ask.appendChild(el(doc, 'span', offerText));
      const button = el(doc, 'button', typeof fixloop.offerLabel === 'string' && fixloop.offerLabel ? fixloop.offerLabel : t(lang, 'fixloop.offerAction'));
      button.setAttribute('type', 'button');
      if (typeof fixloop.onRun === 'function' && typeof button.addEventListener === 'function') button.addEventListener('click', () => { fixloop.onRun(); });
      ask.appendChild(button);
      box.appendChild(ask);
    }
    if (liveText) {
      const live = el(doc, 'p', liveText);
      live.setAttribute('data-forge-fixloop-live', '1');
      box.appendChild(live);
    }
    if (lines.length) {
      const list3 = el(doc, 'ul');
      for (const line of lines) list3.appendChild(el(doc, 'li', String(line)));
      box.appendChild(list3);
    }
    root.appendChild(box);
  }

  // P7 post-10, idea 4, slice 3: the permission row - three presets, the one in force, what it still asks for, and the line that
  // says what a preset does not touch. The panel draws what it is handed and calls back; it never decides anything itself.
  const presets = i.presets || null;
  if (presets) {
    const box = el(doc, 'section');
    box.setAttribute('data-forge-presets', '1');
    box.appendChild(el(doc, 'h3', t(lang, 'preset.title')));
    const current = String(presets.current || 'ask-all');
    const keyOf = (name) => `preset.${String(name).replace(/-([a-z])/g, (_, c) => c.toUpperCase())}`;
    box.appendChild(el(doc, 'p', t(lang, 'preset.current', { name: t(lang, keyOf(current)) })));
    const row = el(doc, 'div');
    row.className = 'preset-actions';
    for (const name of ['ask-all', 'safe-auto', 'full-auto']) {
      const button = el(doc, 'button', t(lang, keyOf(name)));
      button.setAttribute('type', 'button');
      button.setAttribute('data-preset', name);
      if (name === current) button.setAttribute('data-current', '1');
      if (typeof presets.onPick === 'function' && typeof button.addEventListener === 'function') {
        button.addEventListener('click', () => { presets.onPick(name); });
      }
      row.appendChild(button);
    }
    box.appendChild(row);
    box.appendChild(el(doc, 'p', t(lang, `preset.what.${keyOf(current).slice('preset.'.length)}`)));
    box.appendChild(el(doc, 'p', t(lang, 'preset.moneyLine')));
    // The one switch this row owns: the dangerous tools. It is drawn with its state in words as well as the box being ticked, and
    // the hint says what turning it on means, because a checkbox labelled "allow" is not an explanation.
    if (presets.dangerous) {
      const on = presets.dangerous.on === true;
      const wrap = el(doc, 'label');
      wrap.className = 'preset-dangerous';
      wrap.setAttribute('data-forge-dangerous', on ? 'on' : 'off');
      const box2 = doc.createElement('input');
      box2.setAttribute('type', 'checkbox');
      if (on) box2.setAttribute('checked', 'checked');
      if (typeof presets.dangerous.onToggle === 'function' && typeof box2.addEventListener === 'function') {
        box2.addEventListener('change', () => { presets.dangerous.onToggle(!!box2.checked); });
      }
      wrap.appendChild(box2);
      wrap.appendChild(el(doc, 'span', ' ' + t(lang, 'preset.dangerousLabel')));
      box.appendChild(wrap);
      box.appendChild(el(doc, 'p', t(lang, 'preset.dangerousHint')));
    }
    root.appendChild(box);
  }

  // The calls the preset asked about and nobody has answered. Each is one call: grant runs it once, refuse drops it.
  const pending = i.pending || null;
  if (pending) {
    const box = el(doc, 'section');
    box.setAttribute('data-forge-pending', '1');
    box.appendChild(el(doc, 'h3', t(lang, 'preset.pendingTitle')));
    const items = Array.isArray(pending.items) ? pending.items : [];
    if (!items.length) box.appendChild(el(doc, 'p', t(lang, 'preset.pendingNone')));
    else {
      const list = el(doc, 'ul');
      for (const item of items) {
        const li = el(doc, 'li');
        li.setAttribute('data-pending-id', String(item.id));
        const toolName = el(doc, 'span', toolLabel(String(item.tool), lang));
        toolName.setAttribute('title', String(item.tool));
        li.appendChild(toolName);
        li.appendChild(el(doc, 'span', String(item.line)));
        const grant = el(doc, 'button', t(lang, 'preset.grant'));
        grant.setAttribute('type', 'button');
        grant.setAttribute('data-pending-grant', String(item.id));
        if (typeof pending.onGrant === 'function' && typeof grant.addEventListener === 'function') grant.addEventListener('click', () => { pending.onGrant(String(item.id)); });
        const refuse = el(doc, 'button', t(lang, 'preset.refuse'));
        refuse.setAttribute('type', 'button');
        refuse.setAttribute('data-pending-refuse', String(item.id));
        if (typeof pending.onRefuse === 'function' && typeof refuse.addEventListener === 'function') refuse.addEventListener('click', () => { pending.onRefuse(String(item.id)); });
        li.appendChild(grant);
        li.appendChild(refuse);
        list.appendChild(li);
      }
      box.appendChild(list);
    }
    if (pending.lastLine) {
      const done = el(doc, 'div');
      done.setAttribute('data-pending-outcome', pending.lastTone === 'refused' ? 'refused' : 'ok');
      done.appendChild(el(doc, 'p', String(pending.lastLine)));
      box.appendChild(done);
    }
    root.appendChild(box);
  }

  // P7 post-10, idea 3, slice 2: the step's own row - the three restores, what the last one did, and the undo of it. The panel
  // draws the words it is handed; it never decides whether a restore worked. A refusal is drawn as a refusal.
  const snapshots = i.snapshots || null;
  if (snapshots) {
    const box = el(doc, 'section');
    box.setAttribute('data-forge-snapshots', '1');
    box.appendChild(el(doc, 'h3', typeof snapshots.title === 'string' ? snapshots.title : t(lang, 'snap.title')));
    box.appendChild(el(doc, 'p', typeof snapshots.stepLabel === 'string' ? snapshots.stepLabel : t(lang, 'snap.none')));
    const actions = Array.isArray(snapshots.actions) ? snapshots.actions : [];
    if (actions.length) {
      const row = el(doc, 'div');
      row.className = 'snap-actions';
      for (const action of actions) {
        const button = el(doc, 'button', String(action.label));
        button.setAttribute('type', 'button');
        button.setAttribute('data-snap-scope', String(action.scope));
        if (typeof snapshots.onRestore === 'function' && typeof button.addEventListener === 'function') {
          button.addEventListener('click', () => { snapshots.onRestore(String(action.scope)); });
        }
        row.appendChild(button);
      }
      box.appendChild(row);
    }
    const outcome = Array.isArray(snapshots.outcome) ? snapshots.outcome : [];
    if (outcome.length) {
      const shown = el(doc, 'div');
      shown.setAttribute('data-snap-outcome', snapshots.tone === 'refused' ? 'refused' : 'ok');
      const list = el(doc, 'ul');
      for (const line of outcome) list.appendChild(el(doc, 'li', String(line)));
      shown.appendChild(list);
      box.appendChild(shown);
    }
    const undo = snapshots.undo || null;
    if (undo && undo.visible) {
      const button = el(doc, 'button', typeof undo.label === 'string' && undo.label ? undo.label : t(lang, 'snap.undo'));
      button.setAttribute('type', 'button');
      button.setAttribute('data-snap-undo', '1');
      if (typeof snapshots.onUndo === 'function' && typeof button.addEventListener === 'function') button.addEventListener('click', () => { snapshots.onUndo(); });
      box.appendChild(button);
    }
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
