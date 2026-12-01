// P7 slice 10(d) part 1: the page wiring, with no user-visible strings. This is the piece that makes 10(b) and 10(c) reachable
// from the app: the guarded run path over the live registry, and the described subset with its record. Nothing here draws, and
// nothing here decides what the panel says - that is the UI half, which waits on the language decision.
//
// The flag is OFF by default and nothing in V5 changes when it is off: no wrapper is built, no fetch is installed, the registry
// is exactly what V5 made.

import { createGuardedTools } from './guarded-run.js';
import { createDescriber } from './retrieval.js';
import { toolMode } from './egress.js';

/** The flag that turns the tool runtime on. Off unless it is exactly 'on'. */
export const FLAG = 'forge.toolruntime.enforce';

/** @param {any} store @returns {boolean} */
function flagOn(store) {
  try {
    return !!store && typeof store.getItem === 'function' && store.getItem(FLAG) === 'on';
  } catch {
    return false;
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

  const mode = toolMode(store);
  const guarded = createGuardedTools({ tools, records: i.records || [], mode, fetchImpl: i.fetchImpl, log: i.log });
  const describer = createDescriber({ now: i.now });
  const records = Array.isArray(i.records) ? i.records : [];

  const api = Object.freeze({
    flag: FLAG,
    installed: true,
    mode: guarded.mode,
    run: (id, args, ctx) => guarded.run(id, args, ctx),
    attempts: () => guarded.attempts(),
    recordFor: (id) => guarded.recordFor(id),
    plan: (planInput) => describer.plan({ records, ...(planInput || {}) }),
    lastPlan: () => describer.last(),
    lines: () => describer.lines(),
    uninstall() {
      try { if (Forge.toolRuntime === api) delete Forge.toolRuntime; } catch { /* the page keeps it */ }
      return true;
    },
  });
  Forge.toolRuntime = api;
  return api;
}
