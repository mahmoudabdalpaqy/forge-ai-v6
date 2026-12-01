// P7 post-10, idea 2, slice 1: the loop that runs a check, hands the failures to a proposer, applies the proposal and runs
// again - and stops. It decides nothing about what a check IS (that is packages/quality) and nothing about what a patch may
// touch (that is the guarded tool runtime). It never writes a file itself: the only write path it can reach is the guarded
// applier it was handed, and it refuses to start without one.
//
// What this proves: a pass can only come from the check's own state; a broken or unmeasured check is not a failure to fix; a
// failure that repeats anywhere in the run stops the loop; the loop never runs more than three attempts or past its clocks.
// What this does NOT prove: that a proposal is good, or that the check measures the right thing.

import { STATES } from '../quality/index.js';
import { failureDigest } from './digest.js';

/** The stop reasons, closed. `error` is kept for something that broke (a proposer that throws), never for "cannot propose". */
export const STOPPED = Object.freeze(['pass', 'repeated', 'refused', 'inconclusive', 'budget', 'max', 'error']);

/** Three attempts, and no more: a loop that can run ten times is a way to spend a free tier's quota. */
export const MAX_ATTEMPTS = 3;
export const DEFAULT_ATTEMPT_MS = 90_000;
export const DEFAULT_TOTAL_MS = 300_000;

/** The reason an unavailable proposer reports. A refusal, not an error: nothing broke, there is nothing that can propose. */
export const NO_PROPOSER = 'no model available to propose a fix';

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

/** The loop's only write seam. A bare function is not accepted: the applier is the guarded runtime's, and it says so. */
export const GUARDED_APPLY = Symbol.for('forge.fixloop.guarded-apply');

/** @param {any} value @returns {boolean} */
export function isGuardedApply(value) {
  return !!(value && value[GUARDED_APPLY] === true && typeof value.write === 'function');
}

/** @param {any} result @returns {'pass'|'fail'|'error'|'not-run'|'inconclusive'} */
function stateOf(result) {
  const state = result && result.state;
  return STATES.includes(state) ? state : 'inconclusive';
}

/**
 * Run the loop.
 * @param {{check: Function, propose: Function, apply: any, maxAttempts?: number, attemptMs?: number, totalMs?: number,
 *   now?: Function, log?: any[]}} input
 * @returns {Promise<{attempts: any[], stopped: string, reason: string, cap?: string, final: any}>}
 */
export async function runFixLoop(input) {
  const i = /** @type {any} */ (input || {});
  if (typeof i.check !== 'function') throw new Error('fixloop: check is required');
  if (typeof i.propose !== 'function') throw new Error('fixloop: propose is required');
  const now = typeof i.now === 'function' ? i.now : () => Date.now();
  const maxAttempts = clampInt(i.maxAttempts, 1, MAX_ATTEMPTS, MAX_ATTEMPTS);
  const attemptMs = clampInt(i.attemptMs, 1_000, DEFAULT_ATTEMPT_MS, DEFAULT_ATTEMPT_MS);
  const totalMs = clampInt(i.totalMs, 1_000, DEFAULT_TOTAL_MS, DEFAULT_TOTAL_MS);
  const attempts = [];
  const stop = (stopped, reason, extra) => Object.freeze({ attempts: Object.freeze(attempts), stopped, reason, ...(extra || {}), final: attempts.length ? attempts[attempts.length - 1].result : null });

  // Fail closed before anything runs: the loop has no write path of its own, so without the guarded one it does not start.
  if (!isGuardedApply(i.apply)) {
    return stop('error', 'apply is not the guarded write path');
  }

  const started = now();
  const seen = new Set();
  for (let n = 1; n <= maxAttempts; n += 1) {
    if (now() - started >= totalMs) return stop('budget', 'the total time for the loop ran out', { cap: 'total' });

    const t0 = now();
    let result;
    try {
      result = await i.check({ attempt: n });
    } catch (e) {
      attempts.push(Object.freeze({ attempt: n, state: 'error', ms: now() - t0, result: null }));
      return stop('error', `the check threw: ${e && e.message ? e.message : String(e)}`);
    }
    const ms = now() - t0;
    const state = stateOf(result);

    if (ms > attemptMs) {
      attempts.push(Object.freeze({ attempt: n, state, ms, digest: null, result }));
      return stop('budget', 'this attempt took longer than its time limit', { cap: 'attempt' });
    }
    // A pass can only come from the check's own judged state. Nothing here turns an exit code into a pass.
    if (state === 'pass') {
      attempts.push(Object.freeze({ attempt: n, state, ms, digest: null, result }));
      return stop('pass', 'the check passed');
    }
    // A broken or unmeasured check is NOT a failure to fix: looping on it would spend the user's quota fixing the measurement.
    if (state !== 'fail') {
      attempts.push(Object.freeze({ attempt: n, state, ms, digest: null, result }));
      return stop('inconclusive', `the check could not measure a failure (${state}${result && result.reason ? `: ${result.reason}` : ''})`);
    }

    const digest = failureDigest(result);
    attempts.push(Object.freeze({ attempt: n, state, ms, digest, result }));
    // Compared against EVERY digest this run has produced, not just the last one: A, B, A is the same failure coming back.
    if (seen.has(digest)) return stop('repeated', 'the same failure came back');
    seen.add(digest);

    if (now() - started >= totalMs) return stop('budget', 'the total time for the loop ran out', { cap: 'total' });
    if (n === maxAttempts) return stop('max', `stopped after ${maxAttempts} attempts, still failing`);

    let proposal;
    try {
      proposal = await i.propose({ digest, attempt: n, result });
    } catch (e) {
      return stop('error', `the proposer threw: ${e && e.message ? e.message : String(e)}`);
    }
    if (!proposal || proposal.refuse) {
      return stop('refused', (proposal && (proposal.why || proposal.reason)) || NO_PROPOSER);
    }
    let applied;
    try {
      applied = await i.apply.write(proposal.patch, { attempt: n });
    } catch (e) {
      return stop('error', `applying the patch threw: ${e && e.message ? e.message : String(e)}`);
    }
    if (!applied || applied.ok !== true) {
      // A refused write is not a success: the loop stops rather than checking code that was never written.
      return stop('error', (applied && applied.reason) || 'the guarded write path refused the patch');
    }
  }
  return stop('max', `stopped after ${maxAttempts} attempts, still failing`);
}
