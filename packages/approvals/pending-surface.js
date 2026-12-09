// P7 post-10, idea 4: the place an ask lands. The guarded run path holds a call that needs approval and returns
// `E_TOOL_PENDING_APPROVAL` with an id (`packages/tool-runtime/guarded-run.js`, `pending()`). Until this module nothing drew
// that list: a held call waited for an answer nobody could give, which is why the approval floor could not be turned on
// (docs/ENFORCEMENT_MIGRATION.md, "why the flip is gated on the surface").
//
// Two pieces, and the plain one is separate on purpose: `pendingLines` turns held calls into sentences with no document at all,
// so the wording can be tested without a browser, and `mountPendingSurface` draws them and wires the two answers. The surface
// answers through `runtime.resolvePending(id, 'grant' | 'refuse')`, which is the runtime's own one-shot answer: a grant runs
// that call once and gives no standing permission, and the entry leaves the list either way.
import { describeVerdict } from './words.js';
import { shellT } from '../tool-runtime/shell.js';

/**
 * One line per held call: which tool, why it is waiting, and a short, safe view of what it was asked to do. The arguments are
 * shown as keys only: a value could be a path, a query or a command, and the surface is a decision aid, not a log.
 * @param {string} lang
 * @param {{id: string, toolId: string, why?: string, args?: any}[]} entries
 * @param {{titleFor?: (id: string) => string | null, t?: (key: string, params?: any) => string}} [opts]
 * @returns {{id: string, toolId: string, title: string, sentence: string, args: string}[]}
 */
export function pendingLines(lang, entries, opts = {}) {
  const say = typeof opts.t === 'function' ? opts.t : (key, params) => shellT(lang, key, params);
  const list = Array.isArray(entries) ? entries : [];
  return list.map((e) => {
    const named = typeof opts.titleFor === 'function' ? opts.titleFor(e.toolId) : null;
    const keys = e && e.args && typeof e.args === 'object' ? Object.keys(e.args) : [];
    return {
      id: String(e.id),
      toolId: String(e.toolId),
      title: typeof named === 'string' && named.trim() ? named : String(e.toolId),
      sentence: describeVerdict(lang, { decision: 'ask', why: e.why }),
      args: keys.length ? say('shell.pending.args', { keys: keys.join(', ') }) : '',
    };
  });
}

/**
 * The panel: a title, one block per held call with its sentence and two buttons, and a result line after an answer. With
 * nothing held it hides and draws nothing, so a person who never hit an ask sees no change at all.
 * @param {{doc: any, root: any, runtime: any | (() => any), lang?: string | (() => string), t?: (key: string, params?: any) => string}} input
 * @returns {{draw: () => Promise<any[]>}}
 */
export function mountPendingSurface(input) {
  const { doc, root } = input;
  const runtimeNow = () => (typeof input.runtime === 'function' ? input.runtime() : input.runtime);
  const lang = () => ((typeof input.lang === 'function' ? input.lang() : input.lang) === 'en' ? 'en' : 'ar');
  const say = (key, params) => {
    try { return typeof input.t === 'function' ? input.t(key, params) : shellT(lang(), key, params); } catch { return ''; }
  };
  const el = (tag, cls, text) => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    node.setAttribute('dir', 'auto');
    node.textContent = text;
    return node;
  };
  let busy = false;

  async function draw(resultSentence) {
    const runtime = runtimeNow();
    const held = runtime && typeof runtime.pending === 'function' ? runtime.pending() : [];
    if (!Array.isArray(held) || held.length === 0) {
      root.hidden = true;
      root.setAttribute('data-pending', 'none');
      if (typeof root.replaceChildren === 'function') root.replaceChildren();
      return [];
    }
    const lines = pendingLines(lang(), held, {
      titleFor: (id) => {
        try {
          const rec = runtime && typeof runtime.recordFor === 'function' ? runtime.recordFor(id) : null;
          return rec && typeof rec.title === 'string' ? rec.title : null;
        } catch { return null; }
      },
      t: say,
    });
    const nodes = [el('p', 'pending-title', say('shell.pending.title', { n: lines.length }))];
    for (const line of lines) {
      const block = doc.createElement('div');
      block.className = 'pending-item';
      block.setAttribute('data-pending-id', line.id);
      block.appendChild(el('p', 'pending-tool', line.title));
      block.appendChild(el('p', 'pending-why', line.sentence));
      if (line.args) block.appendChild(el('p', 'pending-args', line.args));
      const answer = async (action) => {
        if (busy) return;
        busy = true;
        let said = '';
        try {
          const out = await runtime.resolvePending(line.id, action);
          if (out && out.ok) said = action === 'grant' ? say('shell.pending.granted', { tool: line.title }) : say('shell.pending.refused', { tool: line.title });
          else said = say('shell.pending.failed', { tool: line.title });
        } catch {
          said = say('shell.pending.failed', { tool: line.title });
        }
        busy = false;
        await draw(said);
      };
      const grant = doc.createElement('button');
      grant.type = 'button';
      grant.className = 'pending-grant';
      grant.textContent = say('shell.pending.grant');
      grant.addEventListener('click', () => answer('grant'));
      const refuse = doc.createElement('button');
      refuse.type = 'button';
      refuse.className = 'pending-refuse';
      refuse.textContent = say('shell.pending.refuse');
      refuse.addEventListener('click', () => answer('refuse'));
      block.appendChild(grant);
      block.appendChild(refuse);
      nodes.push(block);
    }
    if (resultSentence) nodes.push(el('p', 'pending-result', resultSentence));
    root.hidden = false;
    root.setAttribute('data-pending', 'on');
    if (typeof root.replaceChildren === 'function') root.replaceChildren(...nodes);
    else { root.textContent = ''; for (const n of nodes) root.appendChild(n); }
    return lines;
  }

  return { draw };
}
