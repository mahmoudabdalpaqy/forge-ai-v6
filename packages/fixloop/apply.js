// P7 post-10, idea 2, slice 1: the loop's only write seam.
// A patch is applied through the SAME guarded tool runtime every other write uses, so a patch gets the same risk and egress
// decision a tool call gets, and a patch that would reach a host its record does not name is refused exactly as a tool call
// would be. Every write lands in the one attempt trail with its attempt number, so "what did the loop change, and on which
// attempt" is readable rather than inferred.
//
// What this proves: the loop cannot write except through a runtime that decides, and a refused write is reported as a failure.
// What this does NOT prove: that the patch is a good change.

import { GUARDED_APPLY } from './loop.js';

/** The tool the applier writes with: the registry's own file write, guarded like any other call. */
export const WRITE_TOOL = 'fs.write';

/**
 * The reason a write reports when the app is holding it for a person's permission. It is a wait, not a fault: the patch was
 * not written, the call is queued on the panel, and the sentence a person reads has to say whose move it is.
 */
export const APPROVAL_REASON = 'the fix needs your permission before it is written';

/**
 * @param {{runtime: any, toolId?: string, log?: any[]}} input
 *   runtime: the guarded tool runtime (the object installToolRuntime returns, or anything with the same `run`)
 * @returns {any} an applier the loop accepts, and the only shape it accepts
 */
export function createFixApplier(input) {
  const i = /** @type {any} */ (input || {});
  const runtime = i.runtime;
  if (!runtime || typeof runtime.run !== 'function') throw new Error('fixloop: the guarded runtime is required');
  const toolId = typeof i.toolId === 'string' && i.toolId ? i.toolId : WRITE_TOOL;
  // The caller passes the SAME array the runtime was installed with, so a patch write and a tool call land in one trail.
  const log = Array.isArray(i.log) ? i.log : null;
  const note = (entry) => { if (log) log.push(Object.freeze({ kind: 'fixloop.write', ...entry })); };
  const applier = {
    [GUARDED_APPLY]: true,
    toolId,
    /**
     * Write one patch: each file through the guarded runtime, in order, stopping at the first refusal.
     * @param {{files?: {path: string, content: string}[]}} patch
     * @param {{attempt?: number}} [meta]
     */
    async write(patch, meta) {
      const files = patch && Array.isArray(patch.files) ? patch.files : [];
      const attempt = meta && Number.isInteger(meta.attempt) ? meta.attempt : null;
      // An empty patch is not a success: the loop would then check code that was never written.
      if (!files.length) return { ok: false, reason: 'the patch has no files' };
      const written = [];
      for (const f of files) {
        const path = f && typeof f.path === 'string' ? f.path : '';
        const content = f && typeof f.content === 'string' ? f.content : null;
        if (!path || content === null) return { ok: false, reason: 'a patch entry needs a path and content', written };
        const r = await runtime.run(toolId, { path, content }, { attempt });
        if (!r || r.ok !== true) {
          // Denied, refused, queued for permission, or threw: the write did not happen, and the loop must not treat it as if it had.
          const code = r && r.code ? String(r.code) : '';
          const reason = code === 'E_TOOL_PENDING_APPROVAL' ? APPROVAL_REASON : ((r && (r.reason || r.code)) || 'the guarded runtime refused the write');
          note({ attempt, path, ok: false, reason, code: code || null });
          return { ok: false, reason, written, path, code: code || null };
        }
        note({ attempt, path, ok: true });
        written.push(path);
      }
      return { ok: true, written };
    },
  };
  return Object.freeze(applier);
}
