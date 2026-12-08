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
 * The reason a write reports when the person answered the panel with a refusal. Not a fault and not a timeout: the fix was
 * offered and declined, and the loop stops on the refusal itself so the panel can say that rather than leave the waiting line up.
 */
export const REFUSED_REASON = 'the fix was refused in the panel';

/** How often a waiting write looks for the answer, and how long it waits when the caller gave it no clock of its own. */
export const WAIT_POLL_MS = 500;
export const DEFAULT_WAIT_MS = 600_000;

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
  const sleep = typeof i.sleep === 'function' ? i.sleep : (ms) => new Promise((resolve) => { globalThis.setTimeout(resolve, ms); });
  const waitPollMs = Number.isInteger(i.waitPollMs) && i.waitPollMs > 0 ? i.waitPollMs : WAIT_POLL_MS;
  /**
   * Wait for a person's answer to a held call. The runtime answered "waiting for your permission" and the call is sitting on the
   * panel; the answer is the only thing that can turn that into a write. A grant runs the call once, and that call's own result
   * is this write's result. A refusal is a refusal. The run's clock is the bound, so an unanswered prompt ends the attempt
   * instead of holding the page open forever.
   * @param {string} pendingId @param {any} meta @returns {Promise<{result?: any, code?: string, reason?: string}>}
   */
  async function waitForAnswer(pendingId, meta) {
    const m = /** @type {any} */ (meta || {});
    const now = typeof m.now === 'function' ? m.now : () => Date.now();
    const read = typeof runtime.resolution === 'function' ? () => runtime.resolution(pendingId) : () => null;
    const deadline = Number.isFinite(m.deadlineAt) ? m.deadlineAt : now() + DEFAULT_WAIT_MS;
    // Say it before the first poll: a screen that goes silent while a prompt is on it is the thing this replaces.
    if (typeof m.onWait === 'function') { try { m.onWait(); } catch { /* a broken listener does not break the run */ } }
    while (now() < deadline) {
      const answer = read();
      if (answer && answer.granted === false) return { code: 'E_TOOL_REFUSED', reason: REFUSED_REASON };
      if (answer && answer.granted === true) {
        return { result: answer.result || { ok: false, code: 'E_TOOL_FAILED', error: 'the granted call reported no result' } };
      }
      await sleep(waitPollMs);
    }
    return { code: 'E_TOOL_PENDING_APPROVAL', reason: APPROVAL_REASON };
  }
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
        const r0 = await runtime.run(toolId, { path, content }, { attempt });
        let r = r0;
        // A held call is a wait, not a refusal: the person has not answered yet, and the attempt stays alive until they do or the
        // run's clock runs out. What the granted call returns is this write's result, so a granted write that failed is still a
        // failure and is never counted as written.
        if (r0 && r0.ok !== true && r0.code === 'E_TOOL_PENDING_APPROVAL' && typeof r0.pendingId === 'string' && r0.pendingId) {
          const waited = await waitForAnswer(r0.pendingId, meta);
          if (waited.code) {
            note({ attempt, path, ok: false, reason: waited.reason, code: waited.code });
            return { ok: false, reason: waited.reason, written, path, code: waited.code };
          }
          r = waited.result;
        }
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
