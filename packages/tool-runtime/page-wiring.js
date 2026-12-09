// P7 slice 10(d) parts 1 and 2: the page wiring, with no user-visible strings. This is the piece that makes 10(b) and 10(c)
// reachable from the app: the guarded run path over the live registry (the registry's own run is REROUTED, so a direct
// Forge.tools.run from V5 code is guarded too), and the described subset with its record. Nothing here draws, and nothing here
// decides what the panel says - that is the UI half, which waits on the language decision.
//
// The flag is OFF by default and nothing in V5 changes when it is off: no wrapper is built, no fetch is installed, the registry
// is exactly what V5 made.

import { createGuardedTools } from './guarded-run.js';
import { readDangerousOptOut } from '../approvals/preset.js';
import { createDescriber } from './retrieval.js';
import { toolMode } from './egress.js';

/** The flag that turns the tool runtime on. Off unless it is exactly 'on'. */
export const FLAG = 'forge.toolruntime.enforce';

/**
 * The flag is ON unless it is exactly 'off'. Why the default changed: the runtime now ships a preset that refuses the tools that
 * run a program or change files on the user's own computer and allows everything else, so installing it does not change what the
 * other 71 calls do. Leaving it off made the deny a switch that only looks enforced - the page's own calls never reached it.
 * @param {any} store @returns {boolean} */
function flagOn(store) {
  try {
    return !(store && typeof store.getItem === 'function' && store.getItem(FLAG) === 'off');
  } catch {
    return true;
  }
}

/**
 * Install the tool runtime on the page's own registry. Idempotent: a second call with the same registry returns the installed
 * object rather than stacking a second guard.
 * @param {{Forge?: any, tools?: any, store?: any, records?: any[], fetchImpl?: Function, log?: any[], now?: Function}} input
 */
export function installToolRuntime(input) {
  const i = /** @type {any} */ (input || {});
  const Forge = i.Forge || null;
  const tools = i.tools || (Forge && Forge.tools) || null;
  if (!Forge) return Object.freeze({ installed: false, reason: 'no Forge', flag: FLAG, mode: 'local-only' });
  if (Forge.toolRuntime && Forge.toolRuntime.installed) return Forge.toolRuntime;
  if (!tools || typeof tools.run !== 'function') return Object.freeze({ installed: false, reason: 'no tool registry', flag: FLAG, mode: 'local-only' });
  // The page's own storage unless one is injected; a module in the page realm reaches the same localStorage the model port reads.
  const store = i.store || (typeof globalThis !== 'undefined' && globalThis.localStorage ? globalThis.localStorage : null);
  if (!flagOn(store)) return Object.freeze({ installed: false, reason: 'the flag is off', flag: FLAG, mode: 'local-only' });
  if (typeof i.fetchImpl !== 'function') return Object.freeze({ installed: false, reason: 'this runtime has no fetch', flag: FLAG, mode: 'local-only' });

  const records = Array.isArray(i.records) ? i.records : [];
  // The ORIGINAL run is what the guard wraps. Rerouting `tools.run` to the guard afterwards must not feed the guard its own
  // output, so the guard is built over a two-method facade of the original registry, and the real registry's configure is the
  // seam that installs the wrapped fetch.
  const originalRun = tools.run;
  const originalConfigure = tools.configure;
  // `this` is bound to the registry itself: a facade that dropped the binding would change what the original run sees.
  const base = { run: originalRun, configure: (c) => originalConfigure.call(tools, c) };
  // ONE attempt trail for the life of the installation, so refresh() does not erase the history the panel reads.
  const trail = Array.isArray(i.log) ? i.log : [];
  // Rebuilt by refresh(): the mode and the flag are read when the runtime is installed, and a change takes a refresh (the same
  // rule the model port follows, where a mode change takes a reload).
  let mode = toolMode(store);
  // The approval engine travels with the installation, and no engine means ask-all inside the guard: the page path cannot install a
  // runtime that runs calls nobody approved.
  let guarded = createGuardedTools({ tools: base, records, mode, fetchImpl: i.fetchImpl, log: trail, timeoutMs: i.timeoutMs, approval: i.approval, dangerousOptOut: readDangerousOptOut(store) });
  // Rerouting is what makes the flag mean anything: while the runtime is installed, the page's own `Forge.tools.run` IS the
  // guarded path, so a direct call from V5 code cannot bypass it. The original is kept and put back by uninstall().
  const describer = createDescriber({ now: i.now });

  const apiMode = { value: guarded.mode };
  const api = Object.freeze({
    flag: FLAG,
    installed: true,
    get mode() { return apiMode.value; },
    run: (id, args, ctx) => guarded.run(id, args, ctx),
    /** Re-read the mode (and with it the guard) without reinstalling. */
    refresh() {
      mode = toolMode(store);
      guarded = createGuardedTools({ tools: base, records, mode, fetchImpl: i.fetchImpl, log: trail, timeoutMs: i.timeoutMs, approval: i.approval, dangerousOptOut: readDangerousOptOut(store) });
      apiMode.value = guarded.mode;
      return guarded.mode;
    },
    attempts: () => guarded.attempts(),
    pending: () => guarded.pending(),
    // The answer a person gave to a held call. A write that is waiting asks for this: the held entry leaves the list when it is
    // answered, so without it a waiter cannot tell a grant from a refusal and waits out its whole clock.
    resolution: (id) => guarded.resolution(id),
    resolvePending: (id, action) => guarded.resolvePending(id, action),
    approval: () => guarded.approval(),
    recordFor: (id) => guarded.recordFor(id),
    plan: (planInput) => describer.plan({ records, ...(planInput || {}) }),
    lastPlan: () => describer.last(),
    lines: () => describer.lines(),
    uninstall() {
      try {
        if (tools.run === routedRun) tools.run = originalRun;
        if (Forge.toolRuntime === api) delete Forge.toolRuntime;
      } catch { /* the page keeps it */ }
      return true;
    },
  });
  // One wrapper on the registry, delegating to whatever guard is current, so refresh() does not have to re-route.
  const routedRun = function routedToolRun(id, args, ctx) { return guarded.run(id, args, ctx); };
  tools.run = routedRun;
  apiMode.value = guarded.mode;
  Forge.toolRuntime = api;
  return api;
}
