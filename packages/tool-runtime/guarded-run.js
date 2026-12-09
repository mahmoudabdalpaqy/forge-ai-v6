// P7 slice 10(b): the run path that enforces tool egress. It wraps a tool registry; it does not replace it, and it needs no
// edit to V5. Every call gets the record's fetch, and every failure comes back as a TOOL result with a tool code - never as
// a model code, so a denied tool can never read as a dead local model and spend an online call.

import { createToolFetch } from './egress.js';
import { createPresetEngine, decide } from '../approvals/preset.js';

const NETWORK_MODES = Object.freeze(['fallback-online', 'online-only']);
/** How long one guarded run may hold the chain before it is reported as timed out. A frozen page is worse than an error. */
export const DEFAULT_RUN_TIMEOUT_MS = 120000;
/** How many unanswered calls the guard keeps. A page left open must not grow this list without bound. */
export const PENDING_CAP = 50;

/**
 * @param {{tools: {run: Function, configure: Function}, records?: any[], mode?: string, fetchImpl: Function,
 *   log?: any[], timeoutMs?: number, approval?: {evaluate: Function}, preset?: string, now?: () => number, dangerousOptOut?: boolean}} input
 */
export function createGuardedTools(input) {
  const i = /** @type {any} */ (input || {});
  const tools = i.tools;
  if (!tools || typeof tools.run !== 'function') throw new Error('guarded tools: a tool registry is required');
  // The wrapped fetch is installed through configure(). A registry without it cannot be guarded at all, so this is refused at
  // construction rather than discovered as a tool that quietly used the page's fetch.
  if (typeof tools.configure !== 'function') throw new Error('guarded tools: the registry must expose configure(), which is where the wrapped fetch is installed');
  if (typeof i.fetchImpl !== 'function') throw new Error('guarded tools: a fetch implementation is required');
  const records = new Map();
  for (const r of Array.isArray(i.records) ? i.records : []) records.set(r.id, r);
  // The same normalisation as the fetch: anything unrecognised is local-only.
  const mode = NETWORK_MODES.includes(i.mode) ? i.mode : 'local-only';
  const log = Array.isArray(i.log) ? i.log : [];
  const timeoutMs = Number.isFinite(Number(i.timeoutMs)) && Number(i.timeoutMs) > 0 ? Number(i.timeoutMs) : DEFAULT_RUN_TIMEOUT_MS;
  // The approval decision. No engine handed in means ask-all, which is V5's behaviour and fails closed: a call nobody approved
  // never reaches the executor. The engine is the only thing consulted, so there is no path around it.
  const approval = i.approval && typeof i.approval.evaluate === 'function' ? i.approval : createPresetEngine({ preset: i.preset, dangerousOptOut: i.dangerousOptOut === true });
  const now = typeof i.now === 'function' ? i.now : () => Date.now();
  // Calls the preset asked about and nobody has answered. Each is one call, not a standing permission: slice 3 surfaces these.
  // Ids come from a counter, never from the list's length: an entry that is granted or refused leaves the list, and a reused id
  // would let an answer land on the wrong call. The list is capped so a page left open cannot grow it without bound; the oldest
  // entry is dropped, and it is dropped as a whole entry rather than silently renumbered.
  const pending = [];
  let pendingSeq = 0;
  // The answer a person gave to each held call, kept after the entry leaves the list. A caller that is WAITING on its own held
  // call cannot see the entry any more once it is answered, and "the entry is gone" cannot tell a grant from a refusal. The map
  // is bounded like the list it mirrors: this is a record of recent answers, not a log.
  const resolved = new Map();
  const rememberAnswer = (entry, answer) => {
    resolved.set(entry.id, Object.freeze(answer));
    while (resolved.size > PENDING_CAP) {
      const oldest = resolved.keys().next().value;
      resolved.delete(oldest);
    }
    return resolved.get(entry.id);
  };
  // The fetch the registry had BEFORE any guarded run: the one thing every run restores to. Restoring a per-run "previous" is
  // not ordering-proof - two calls that both start before the first times out hand each other a dead fetch - so the baseline is
  // captured once, here, and the registry is exactly what V5 made whenever nothing is running.
  const configured = typeof tools.configure === 'function';
  const baselineFetch = configured ? (tools.configure({}) || {}).fetch : undefined;
  // How deep we are inside a tool that is already running through this guard. A tool whose own code calls Forge.tools.run
  // must not queue behind itself: at depth > 0 the call runs inline, and only top-level calls take the chain.
  let depth = 0;
  // Set when a run timed out and its own finally has not yet brought the depth back to 0. While it is set, a top-level call is
  // REFUSED rather than run inline: the abandoned run still owns the registry's configured fetch, and running alongside it would
  // interleave two tools under each other's records.
  let stuck = false;

  // V5's registry keeps ONE configured context, so the wrapped fetch is process-global while a run is in flight. Two
  // overlapping runs would each judge the other's fetch, so runs are serialised here. The cost is real (one tool at a time
  // through this path) and it is the only way to keep the record honest without editing V5.
  let chain = Promise.resolve();
  const serial = (fn) => {
    const next = chain.then(fn, fn);
    // A second line of defence: if a run never settles, the chain still moves on and the caller gets an error instead of a page
    // that waits forever. The abandoned run's rejection is swallowed so it cannot surface as an unhandled rejection.
    let timer = null;
    // Deliberately NOT unref'd: an unref'd timer lets a runtime with nothing else pending exit before it fires, which is exactly
    // the case this exists for.
    const expiry = new Promise((resolve) => { timer = globalThis.setTimeout(() => resolve('timeout'), timeoutMs); });
    const raced = Promise.race([next.then((v) => ({ done: v })), expiry.then(() => ({ timedOut: true }))]);
    next.catch(() => {});
    chain = raced.then(() => { if (timer) globalThis.clearTimeout(timer); }, () => { if (timer) globalThis.clearTimeout(timer); });
    return raced.then((outcome) => {
      const o = /** @type {any} */ (outcome);
      if (o && o.timedOut) return { timedOut: true };
      return o ? o.done : undefined;
    });
  };

  /**
   * A granted call. The user answered THIS call, so the preset is not consulted again - but the record is: decide() under
   * full-auto allows exactly what the record permits and denies what it does not (switched off, a host list that cannot be read,
   * a path that cannot be resolved, money). A grant is one call, never a standing permission, and it is not a way past the
   * record either.
   */
  function grantedDecision(record, call) {
    const recheck = decide({ record, call, preset: 'full-auto' });
    if (recheck.decision === 'deny') return recheck;
    return Object.freeze({ decision: 'allow', why: 'granted', preset: approval.preset ? approval.preset() : 'ask-all' });
  }

  async function runOnce(id, args, ctx, options) {
    const record = records.get(id) || null;
    if (!record) {
      return Object.freeze({ ok: false, code: 'E_TOOL_UNRECORDED', error: `tool ${id} has no record, so it is not run` });
    }
    const a = args && typeof args === 'object' ? args : {};
    // Decided here, before the fetch, before the executor: allow runs, deny is refused with its reason, and ask is held as a
    // pending approval and does NOT run. The record's own hosts are the hosts this call may reach, so a record naming a paid host
    // is caught by the money net even when it never marked itself as spending.
    // A call the user granted is not asked about again, but the RECORD is read again when the answer lands: a tool switched off
    // while its call waited does not run, a host list that cannot be read is refused, and money stays refused. It cannot be a
    // money call in the first place: a spending record and a paid host are DENIED before any preset is read, so they never
    // become pending and there is nothing to grant.
    const approved = !!(options && options.approved === true);
    const call = {
      path: a.path !== undefined ? a.path : a.file,
      hosts: record.egress && Array.isArray(record.egress.hosts) ? record.egress.hosts : [],
      enabled: typeof tools.enabled === 'function' ? tools.enabled(id) : undefined,
    };
    const decision = approved ? grantedDecision(record, call) : approval.evaluate({ record, call });
    if (decision.decision !== 'allow') {
      if (decision.decision === 'deny') {
        return Object.freeze({ ok: false, code: 'E_TOOL_DENIED', toolId: id, why: decision.why, preset: decision.preset, error: `tool ${id} was not run: ${decision.why}` });
      }
      pendingSeq += 1;
      const entry = Object.freeze({ id: `pending-${pendingSeq}`, at: now(), toolId: id, why: decision.why, preset: decision.preset, args: { ...a } });
      pending.push(entry);
      while (pending.length > PENDING_CAP) pending.shift();
      return Object.freeze({ ok: false, code: 'E_TOOL_PENDING_APPROVAL', toolId: id, why: decision.why, preset: decision.preset, pendingId: entry.id, error: `tool ${id} is waiting for your approval: ${decision.why}` });
    }
    const toolFetch = createToolFetch({ record, mode, fetchImpl: i.fetchImpl, log });
    const callCtx = { ...(ctx || {}), fetch: toolFetch };
    const start = log.length;
    // A tool that swallows the refusal and reports its own error still gets the egress code: the attempt trail is the
    // authority on whether this call was stopped at the door.
    const deniedHere = () => log.slice(start).some((a) => a && a.decision === 'denied');
    // V5 tools take their fetch from the registry's configured context (`Forge.tools.configure`), not from a per-call
    // argument, so the wrapped fetch is installed there for this call - and the previous one is put back afterwards, or the
    // next direct registry call would be judged by this tool's record.
    if (configured) tools.configure({ fetch: toolFetch });
    depth += 1;
    try {
      const result = await tools.run(id, a, callCtx);
      if (deniedHere() && !(result && result.ok === false)) {
        // Whatever the tool claims, a call that was stopped at the door did not succeed.
        return Object.freeze({ ok: false, code: 'E_TOOL_EGRESS_DENIED', toolId: id, error: `tool ${id} was refused network access and reported success anyway` });
      }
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
    } finally {
      depth -= 1;
      if (depth === 0) stuck = false;
      // Always the baseline, never a per-run previous: whichever run finishes last, the registry ends where V5 left it.
      if (configured) tools.configure({ fetch: baselineFetch });
    }
  }

  return Object.freeze({
    mode,
    approval: () => approval,
    pending: () => pending.slice(),
    /** The answer given to a held call, or null while it is still waiting. Read-only: it cannot grant or refuse anything. */
    resolution: (pendingId) => resolved.get(pendingId) || null,
    /**
     * Answer a held call: grant runs it once and only once, refuse drops it. The entry leaves the list either way, so an answer
     * cannot be replayed, and a granted entry carries no standing permission - the next call asks again. A grant re-reads the
     * record before it runs (see grantedDecision), so a tool switched off, or a record whose host list no longer reads, while the
     * call waited does not run on the answer. Reachable from page code, so it is a convention and not a boundary: any script in
     * the page can call it, exactly as it can call the registry itself.
     */
    resolvePending(pendingId, action) {
      const index = pending.findIndex((entry) => entry.id === pendingId);
      if (index < 0) return Promise.resolve(Object.freeze({ ok: false, code: 'E_PENDING_UNKNOWN', error: `no held call with id ${pendingId}` }));
      const entry = pending[index];
      pending.splice(index, 1);
      if (action !== 'grant') {
        rememberAnswer(entry, { granted: false, ok: false, toolId: entry.toolId });
        return Promise.resolve(Object.freeze({ ok: true, granted: false, toolId: entry.toolId }));
      }
      return runOnce(entry.toolId, entry.args, null, { approved: true }).then((outcome) => {
        rememberAnswer(entry, { granted: true, ok: !!(outcome && outcome.ok), toolId: entry.toolId, result: outcome });
        return Object.freeze({ ok: !!(outcome && outcome.ok), granted: true, toolId: entry.toolId, result: outcome });
      });
    },
    attempts: () => log.slice(),
    recordFor: (id) => records.get(id) || null,
    /**
     * @param {string} id
     * @param {any} [args]
     * @param {any} [ctx]
     */
    run(id, args, ctx) {
      // Reentrant (a tool calling another tool through the same guard): inline, never queued behind ourselves.
      // Checked FIRST: while a timed-out run is still out, no new call starts - not a top-level one, and not one the abandoned
      // tool makes on its way to its own end. Its work is abandoned; the guard is held until its finally brings depth to 0.
      if (stuck) {
        return Promise.resolve(Object.freeze({ ok: false, code: 'E_TOOL_TIMEOUT', toolId: id, error: `a previous tool run did not settle, so ${id} was not started; the guard is held until it does` }));
      }
      if (depth > 0) return runOnce(id, args, ctx);
      return serial(() => runOnce(id, args, ctx)).then((outcome) => {
        const o = /** @type {any} */ (outcome);
        if (o && o.timedOut) {
          stuck = true;
          return Object.freeze({ ok: false, code: 'E_TOOL_TIMEOUT', toolId: id, error: `tool ${id} did not settle within ${timeoutMs}ms; the run was abandoned so later runs could continue` });
        }
        return outcome;
      });
    },
  });
      }
