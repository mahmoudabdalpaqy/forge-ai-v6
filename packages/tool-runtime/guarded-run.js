// P7 slice 10(b): the run path that enforces tool egress. It wraps a tool registry; it does not replace it, and it needs no
// edit to V5. Every call gets the record's fetch, and every failure comes back as a TOOL result with a tool code - never as
// a model code, so a denied tool can never read as a dead local model and spend an online call.

import { createToolFetch } from './egress.js';

/**
 * @param {{tools: {run: Function}, records?: any[], mode?: string, fetchImpl: Function, log?: any[]}} input
 */
export function createGuardedTools(input) {
  const i = /** @type {any} */ (input || {});
  const tools = i.tools;
  if (!tools || typeof tools.run !== 'function') throw new Error('guarded tools: a tool registry is required');
  if (typeof i.fetchImpl !== 'function') throw new Error('guarded tools: a fetch implementation is required');
  const records = new Map();
  for (const r of Array.isArray(i.records) ? i.records : []) records.set(r.id, r);
  const mode = typeof i.mode === 'string' ? i.mode : 'local-only';
  const log = Array.isArray(i.log) ? i.log : [];

  return Object.freeze({
    mode,
    attempts: () => log.slice(),
    recordFor: (id) => records.get(id) || null,
    /**
     * @param {string} id
     * @param {any} [args]
     * @param {any} [ctx]
     */
    async run(id, args, ctx) {
      const record = records.get(id) || null;
      if (!record) {
        return Object.freeze({ ok: false, code: 'E_TOOL_UNRECORDED', error: `tool ${id} has no record, so it is not run` });
      }
      const toolFetch = createToolFetch({ record, mode, fetchImpl: i.fetchImpl, log });
      const callCtx = { ...(ctx || {}), fetch: toolFetch };
      // V5 tools take their fetch from the registry's configured context (`Forge.tools.configure`), not from a per-call
      // argument, so the wrapped fetch is installed there for this call. That is the one seam this wrapper needs, and it
      // needs no edit to V5: configure() is public.
      if (typeof tools.configure === 'function') tools.configure({ fetch: toolFetch });
      const start = log.length;
      // A tool that swallows the refusal and reports its own error still gets the egress code: the attempt trail is the
      // authority on whether this call was stopped at the door.
      const deniedHere = () => log.slice(start).some((a) => a && a.decision === 'denied');
      try {
        const result = await tools.run(id, args || {}, callCtx);
        if (result && result.ok === false) {
          const code = deniedHere() ? 'E_TOOL_EGRESS_DENIED' : (result.code || 'E_TOOL_FAILED');
          return Object.freeze({ ...result, code, toolId: id });
        }
        return result;
      } catch (err) {
        const e = /** @type {any} */ (err || {});
        return Object.freeze({
          ok: false,
          code: e.code === 'E_TOOL_EGRESS_DENIED' || deniedHere() ? 'E_TOOL_EGRESS_DENIED' : 'E_TOOL_FAILED',
          error: String(e.message || e),
          toolId: id,
        });
      }
    },
  });
}
