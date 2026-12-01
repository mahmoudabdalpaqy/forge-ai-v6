// P7 slice 10(c): which tool descriptions the model is shown, and the record of what was sent.
// What this proves: at 200 tools the described subset stays inside a token budget, descriptions are dropped WHOLE by rank and
// never cut mid-sentence, the cap is 12, and the subset that went out is recorded so a "what was sent" view reads the record
// instead of recomputing it. What this does NOT prove: that the ranking is good (it is the registry's lexical rule), or that a
// description is honest - a description is untrusted text and is rendered as data, never as an instruction.

import { estimateTokens as defaultEstimate } from '../model/profiles.js';

/** The hard cap on described tools per request, whatever the budget allows. */
export const MAX_DESCRIBED = 12;

/**
 * The registry's lexical rule, as a default: keyword, group and id-prefix hits against the request text. Deterministic, local,
 * no provider. A caller with the live registry should pass its own `rank`.
 * @param {any[]} records @param {string} text @returns {any[]}
 */
export function lexicalRank(records, text) {
  const q = String(text || '').toLowerCase();
  const scored = [];
  for (const r of Array.isArray(records) ? records : []) {
    const keys = [...(Array.isArray(r.keywords) ? r.keywords : []), r.group, String(r.id || '').split('.')[0]];
    let s = 0;
    for (const k of keys) if (k && q.includes(String(k).toLowerCase())) s += 2;
    if (r.group === 'files' || r.group === 'project') s += 1;
    if (s > 0) scored.push([s, r]);
  }
  scored.sort((a, b) => (b[0] - a[0]) || (String(a[1].id) < String(b[1].id) ? -1 : 1));
  return scored.map((x) => x[1]);
}

/**
 * One description line, as the model sees it. The `net` marker is what stops a tool that reads a page sitting next to a tool
 * that runs code with no visible difference.
 * @param {any} record @returns {string}
 */
export function renderDescription(record) {
  const r = record || {};
  const args = r.args && typeof r.args === 'object' ? Object.keys(r.args).join(', ') : '';
  const risk = r.risk && r.risk !== 'read' ? ` [${r.risk}]` : '';
  const net = r.egress && r.egress.needs ? ' [net]' : '';
  return `- ${r.id}(${args}): ${plain(r.description)}${risk}${net}`;
}

/**
 * A description is data written by whoever wrote the tool, so it cannot be allowed to write the block: a newline would
 * forge a second tool row, and a "[net]" or "[run]" inside it would claim a marker the renderer did not put there. Control
 * characters and newlines become spaces, whitespace collapses, and a marker-shaped token in the text is shown as "(net)".
 * @param {unknown} value @returns {string}
 */
export function plain(value) {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  return raw
    // C0/C1 controls, the Unicode line and paragraph separators, and the bidi overrides that can reorder a line on screen.
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\[(net|read|write|run)\]/gi, (m, word) => `(${word})`);
}

/**
 * Choose the described subset: `min(max, what the budget allows)`, dropping WHOLE descriptions by rank.
 * @param {{records?: any[], text?: string, budgetTokens?: number, reservedTokens?: number, max?: number,
 *   rank?: Function, estimate?: Function, now?: Function}} input
 */
export function planToolSubset(input) {
  const i = /** @type {any} */ (input || {});
  const estimate = typeof i.estimate === 'function' ? i.estimate : defaultEstimate;
  const max = Number.isFinite(Number(i.max)) && Number(i.max) > 0 ? Math.min(Number(i.max), MAX_DESCRIBED) : MAX_DESCRIBED;
  const budget = Number.isFinite(Number(i.budgetTokens)) ? Number(i.budgetTokens) : 0;
  const reserved = Number.isFinite(Number(i.reservedTokens)) ? Number(i.reservedTokens) : 0;
  const room = Math.max(0, budget - reserved);
  const ranked = typeof i.rank === 'function'
    ? (i.rank(i.records || [], String(i.text || ''), { max }) || [])
    : lexicalRank(i.records || [], String(i.text || ''));

  const candidates = ranked.slice(0, max);
  const dropped = ranked.slice(max).map((r) => Object.freeze({ id: r.id, reason: 'over-limit', tokens: estimate(renderDescription(r)) }));
  // A tool the ranking never returned is still accounted for: "why was X not described" has an answer (not-relevant, no cost)
  // instead of silence. described + dropped + not-relevant always equals the records handed in.
  const rankedIds = new Set(ranked.map((r) => r.id));
  const notRelevant = (i.records || []).filter((r) => !rankedIds.has(r.id)).map((r) => Object.freeze({ id: r.id, reason: 'not-relevant', tokens: 0 }));
  const described = [];
  let used = 0;
  for (const r of candidates) {
    const line = renderDescription(r);
    const tokens = estimate(line);
    if (used + tokens > room) {
      // Whole descriptions only: the next tool is skipped, not cut, and the ranking order is kept for the ones that fit.
      dropped.push(Object.freeze({ id: r.id, reason: 'over-budget', tokens }));
      continue;
    }
    used += tokens;
    described.push(r);
  }
  // The lines are snapshotted here, frozen, and never re-rendered: a description edited after the plan must not change what
  // the record says was sent.
  const lines = Object.freeze(described.map((r) => renderDescription(r)));
  return Object.freeze({
    described: Object.freeze(described),
    lines,
    dropped: Object.freeze([...dropped, ...notRelevant]),
    tokens: used,
    budget: room,
    max,
    ranked: ranked.length,
    notRelevant: notRelevant.length,
    at: typeof i.now === 'function' ? i.now() : new Date().toISOString(),
  });
}

/**
 * The record of what was actually sent. `last()` is what a "what was sent" view reads; it is never recomputed from the
 * request, because a recomputation can drift from what the model saw.
 * @param {{estimate?: Function, now?: Function}} [input]
 */
export function createDescriber(input) {
  const i = /** @type {any} */ (input || {});
  let last = null;
  return Object.freeze({
    plan(planInput) {
      last = planToolSubset({ ...(planInput || {}), estimate: i.estimate || (planInput && planInput.estimate), now: i.now || (planInput && planInput.now) });
      return last;
    },
    last: () => last,
    lines: () => (last ? last.lines.slice() : []),
  });
}
