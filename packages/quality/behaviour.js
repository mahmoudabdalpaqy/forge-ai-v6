// Running the probe through the computer helper, and saying plainly what came back.
//
// The page cannot open a socket, so this module never runs anything itself: the caller supplies writeFile/run/undo (in the
// app these are the helper's /fs/write, /run and /fs/undo), which keeps the whole decision testable without a helper.
//
// Two rules, both from runs 47652633806/47652639003/47654663970:
//  - a probe that did not run is never a pass, and the line names what was missing (helper, Python, or a probe for this
//    program) so the user can fix it in a minute;
//  - the file is still written when the probe fails - the user sees it marked, rather than the work disappearing.
import { probePlan, parseProbeResult } from './probe.js';

export const SCRATCH = '.forge-gate';
export const PROBE_ERROR_TAG = 'behaviour: ';

/**
 * @param {Record<string, string>} files the candidate file map (path -> content)
 * @param {{
 *   probePlan?: (files: Record<string, string>) => any,
 *   parse?: (text: unknown, exitCode: number|null) => {state: string, reason: string},
 *   writeFile?: (path: string, content: string) => Promise<{undoId?: string}|null>,
 *   run?: (argv: string[], cwd: string) => Promise<{output?: string, exitCode?: number|null, timedOut?: boolean}>,
 *   undo?: (undoId: string) => Promise<unknown>,
 *   helper?: 'connected'|'absent',
 *   python?: boolean|undefined,
 *   scratch?: string,
 * }} deps
 * @returns {Promise<{state: 'pass'|'fail'|'error'|'none', ran: boolean, applies: boolean, reason: string, entry?: string|null, port?: number|null}>}
 */
export async function behaviourCheck(files, deps = {}) {
  const plan = (deps.probePlan || probePlan)(files);
  if (!plan || !plan.applies) return { state: 'none', ran: false, applies: false, reason: (plan && plan.reason) || 'no probe applies to this change', entry: null, port: null };
  if (deps.helper !== 'connected') return { state: 'none', ran: false, applies: true, reason: 'the computer helper is not connected, so Forge cannot run the program at all', entry: plan.entry, port: plan.port };
  const isPython = /\.py$/i.test(String(plan.entry || ''));
  if (isPython && deps.python === false) return { state: 'none', ran: false, applies: true, reason: 'no Python was found on this computer, so Forge cannot run the program', entry: plan.entry, port: plan.port };
  if (typeof deps.writeFile !== 'function' || typeof deps.run !== 'function') return { state: 'none', ran: false, applies: true, reason: 'Forge has no way to run a program here (no helper writer or runner)', entry: plan.entry, port: plan.port };

  const scratch = String(deps.scratch || SCRATCH).replace(/\/+$/, '');
  const written = [];
  let out = null;
  let failure = null;
  try {
    for (const f of plan.files) {
      const w = await deps.writeFile(scratch + '/' + f.path, f.content);
      if (w && w.undoId) written.push(w.undoId);
    }
    out = await deps.run(plan.argv, scratch);
  } catch (e) {
    failure = String((e && e.message) || e).slice(0, 200);
  } finally {
    if (typeof deps.undo === 'function') for (const id of written) { try { await deps.undo(id); } catch { /* the scratch file stays; it is not the user's work */ } }
  }
  if (failure) return { state: 'none', ran: false, applies: true, reason: `the helper could not run the probe: ${failure}`, entry: plan.entry, port: plan.port };
  if (!out) return { state: 'none', ran: false, applies: true, reason: 'the helper returned nothing for the probe', entry: plan.entry, port: plan.port };
  if (out.timedOut) return { state: 'error', ran: true, applies: true, reason: 'the probe timed out', entry: plan.entry, port: plan.port };
  const verdict = (deps.parse || parseProbeResult)(out.output, Number.isInteger(out.exitCode) ? out.exitCode : null);
  return { state: /** @type {'pass'|'fail'|'error'|'none'} */ (verdict.state), applies: true, ran: verdict.state === 'pass' || verdict.state === 'fail' || verdict.state === 'error', reason: verdict.reason, entry: plan.entry, port: plan.port };
}

/**
 * A probe failure as a gate error string, so it can travel the same fix round as a syntax error, and be told apart from one.
 * @param {{reason?: string}|null|undefined} result
 * @returns {string}
 */
export function probeError(result) {
  return PROBE_ERROR_TAG + String((result && result.reason) || 'the program did not do what was asked').slice(0, 240);
}

/** @param {unknown} err @returns {boolean} */
export function isProbeError(err) {
  return typeof err === 'string' && err.startsWith(PROBE_ERROR_TAG);
}

/** @param {unknown} errs @returns {boolean} true when the only errors left are probe failures */
export function probeOnly(errs) {
  return Array.isArray(errs) && errs.length > 0 && errs.every(isProbeError);
}

/**
 * The sentence for a behaviour result. True in every state: nothing here says a program works unless the probe came back
 * through it.
 * @param {{state: string, reason?: string, entry?: string|null}} result
 * @returns {string}
 */
export function behaviourLine(result) {
  const why = String((result && result.reason) || '').slice(0, 240);
  const state = result && result.state;
  if (state === 'pass') return '🧪 Gate passed: the program ran and a real SOCKS5 client greeting and CONNECT came back through it.';
  if (state === 'fail') return `🧪 Gate: the program ran and did not do what you asked - ${why}. It is written below, marked as failing.`;
  if (state === 'error') return `🧪 Gate: Forge could not test this program (${why}), so nothing here says it works.`;
  return `🧪 Gate: Forge could not test whether this program works: ${why}. Nothing here says it works.`;
}
