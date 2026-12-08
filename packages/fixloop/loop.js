// P7 post-10, idea 2, slice 1: the loop that runs a check, hands the failures to a proposer, applies the proposal and runs
// again - and stops. It decides nothing about what a check IS (that is packages/quality) and nothing about what a patch may
// touch (that is the guarded tool runtime). It never writes a file itself: the only write path it can reach is the guarded
// applier it was handed, and it refuses to start without one.
//
// What this proves: a pass can only come from the check's own state and is never reported as a budget stop; a broken or
// unmeasured check is not a failure to fix; a failure that repeats anywhere in the run stops the loop and says which one; an
// attempt is one clock over check, propose and apply, and a write the app holds for a person's permission keeps that attempt
// alive inside that clock instead of ending the run; the loop never runs more than three attempts or past its clocks.
// What this does NOT prove: that a proposal is good, or that the check measures the right thing.

import { STATES } from '../quality/index.js';
import { failureDigest, failingUnits } from './digest.js';

/** The stop reasons, closed. `error` is kept for something that broke (a proposer that throws), never for "cannot propose". */
export const STOPPED = Object.freeze(['pass', 'repeated', 'refused', 'inconclusive', 'budget', 'max', 'error']);

/** Three attempts, and no more: a loop that can run ten times is a way to spend a free tier's quota. */
export const MAX_ATTEMPTS = 3;
export const DEFAULT_ATTEMPT_MS = 90_000;
export const DEFAULT_TOTAL_MS = 300_000;
// The ceilings. An attempt has to be able to hold one fix-sized model call (packages/fixloop/propose.js FIX_CALL_MS) plus the
// check around it, or the cap kills an honest proposal before the port's own deadline can fire. The defaults stay small: a
// caller that wants the longer clocks asks for them.
export const MAX_ATTEMPT_MS = 600_000;
export const MAX_TOTAL_MS = 1_500_000;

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

/** The failing units' ids, for a reason a person can read. Capped: a reason line is not a log file. */
function unitIds(result) {
  const ids = failingUnits(result).map((u) => u.id).slice(0, 5);
  return ids.length ? ids.join(', ') : 'no unit ids reported';
}

/**
 * Run the loop.
 * @param {{check: Function, propose: Function, apply: any, maxAttempts?: number, attemptMs?: number, totalMs?: number,
 *   now?: Function, log?: any[], onProgress?: Function}} input
 * @returns {Promise<{attempts: any[], stopped: string, reason: string, maxAttempts: number, cap?: string, final: any}>}
 */
export async function runFixLoop(input) {
  const i = /** @type {any} */ (input || {});
  if (typeof i.check !== 'function') throw new Error('fixloop: check is required');
  if (typeof i.propose !== 'function') throw new Error('fixloop: propose is required');
  const now = typeof i.now === 'function' ? i.now : () => Date.now();
  const maxAttempts = clampInt(i.maxAttempts, 1, MAX_ATTEMPTS, MAX_ATTEMPTS);
  const attemptMs = clampInt(i.attemptMs, 1_000, MAX_ATTEMPT_MS, DEFAULT_ATTEMPT_MS);
  const totalMs = clampInt(i.totalMs, 1_000, MAX_TOTAL_MS, DEFAULT_TOTAL_MS);
  // One attempt can never be allowed more time than the whole loop has: otherwise a misconfiguration (a 90s attempt cap
  // inside a 60s total) would refuse to run anything at all.
  const attemptCap = Math.min(attemptMs, totalMs);
  const attempts = [];
  // maxAttempts travels with the result: the counter says "attempt 2 of 3" and must not read the number off a literal.
  // A listener is told which attempt is running and what it is about to do, BEFORE the step runs, so a panel can say so
  // instead of going silent for the length of a model call. It is never told anything once the run has stopped, and a
  // listener that throws is the panel's problem, not the run's.
  const say = (attempt, step) => {
    if (typeof i.onProgress !== 'function') return;
    try { i.onProgress(Object.freeze({ attempt, maxAttempts, step })); } catch { /* a broken listener does not break the run */ }
  };
  const stop = (stopped, reason, extra) => Object.freeze({ attempts: Object.freeze(attempts), stopped, reason, maxAttempts, ...(extra || {}), final: attempts.length ? attempts[attempts.length - 1].result : null });

  // Fail closed before anything runs: the loop has no write path of its own, so without the guarded one it does not start.
  if (!isGuardedApply(i.apply)) {
    return stop('error', 'apply is not the guarded write path');
  }

  const started = now();
  const seen = new Set();
  for (let n = 1; n <= maxAttempts; n += 1) {
    // ONE rule for the total budget, and it is checked before the attempt starts: do not begin work that cannot finish inside
    // the time the loop has. A second "elapsed >= total" check would be dead code, because this one already fires in every
    // state where that one would (remaining time is never larger than the time left).
    const spent = now() - started;
    if (totalMs - spent < attemptCap) return stop('budget', 'not enough time left for another attempt', { cap: 'total' });

    // One clock for the whole attempt: the check, the proposal and the write are one unit of work, and a slow proposer or a
    // slow write is as much of an attempt as a slow check.
    const t0 = now();
    // How long the proposer itself took, when it was asked at all. A slow model port and a wrong patch look the same in the
    // attempt's total ms, and on a loaded runner that difference decides whether a failure belongs to the model or the machine.
    // null means the attempt never asked, so nothing is invented for it.
    let proposeMs = null;
    let result;
    say(n, 'check');
    try {
      result = await i.check({ attempt: n });
    } catch (e) {
      attempts.push(Object.freeze({ attempt: n, state: 'error', ms: now() - t0, digest: null, result: null }));
      return stop('error', `the check threw: ${e && e.message ? e.message : String(e)}`);
    }
    const state = stateOf(result);
    const record = (extra) => attempts.push(Object.freeze({ attempt: n, state, ms: now() - t0, proposeMs, digest: null, result, ...(extra || {}) }));

    // The state is judged FIRST. A green run that took a while is a pass, not a budget stop: the cap exists to bound a loop
    // that is failing, never to turn a success into a failure.
    if (state === 'pass') {
      record();
      return stop('pass', 'the check passed');
    }
    // A broken or unmeasured check is NOT a failure to fix: looping on it would spend the user's quota fixing the measurement.
    if (state !== 'fail') {
      record();
      return stop('inconclusive', `the check could not measure a failure (${state}${result && result.reason ? `: ${result.reason}` : ''})`);
    }

    const digest = failureDigest(result);
    // Compared against EVERY digest this run has produced, not just the last one: A, B, A is the same failure coming back.
    if (seen.has(digest)) {
      record({ digest });
      return stop('repeated', `the same failure came back: ${unitIds(result)}`);
    }
    seen.add(digest);

    if (n === maxAttempts) {
      record({ digest });
      if (now() - t0 > attemptCap) return stop('budget', 'this attempt took longer than its time limit', { cap: 'attempt' });
      return stop('max', `stopped after ${maxAttempts} attempts, still failing`);
    }

    let proposal;
    say(n, 'propose');
    const p0 = now();
    try {
      proposal = await i.propose({ digest, attempt: n, result });
      proposeMs = now() - p0;
    } catch (e) {
      // A proposer that throws still took time, and that time is evidence: record it before stopping.
      proposeMs = now() - p0;
      record({ digest });
      return stop('error', `the proposer threw: ${e && e.message ? e.message : String(e)}`);
    }
    if (!proposal || proposal.refuse) {
      record({ digest });
      return stop('refused', (proposal && (proposal.why || proposal.reason)) || NO_PROPOSER);
    }
    let applied;
    say(n, 'apply');
    // The write can have to wait for a person's permission. It gets the RUN's clock, not a clock of its own: an attempt is bounded
    // by min(its own cap, the total budget), and an unanswered prompt has to end inside that bound rather than hold the page.
    const deadlineAt = Math.min(t0 + attemptCap, started + totalMs);
    try {
      applied = await i.apply.write(proposal.patch, { attempt: n, deadlineAt, now, onWait: () => say(n, 'waiting') });
    } catch (e) {
      record({ digest });
      return stop('error', `applying the patch threw: ${e && e.message ? e.message : String(e)}`);
    }
    if (!applied || applied.ok !== true) {
      // A refused write is not a success: the loop stops rather than checking code that was never written. What the applier
      // did write before the refusal is kept in the record, so a half-applied patch is visible rather than assumed away.
      record({ digest, written: applied && Array.isArray(applied.written) ? applied.written : [] });
      // A person's refusal is its own stop reason: the panel says the fix was refused, not that the app is still waiting, and not
      // that something broke.
      if (applied && applied.code === 'E_TOOL_REFUSED') return stop('refused', applied.reason || 'the fix was refused');
      return stop('error', (applied && applied.reason) || 'the guarded write path refused the patch');
    }
    record({ digest, written: applied.written });
    // The cap is tested after the write, so it covers the whole attempt and not only its check.
    if (now() - t0 > attemptCap) return stop('budget', 'this attempt took longer than its time limit', { cap: 'attempt' });
  }
  return stop('max', `stopped after ${maxAttempts} attempts, still failing`);
}
