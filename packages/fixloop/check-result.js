// P7 post-10, idea 2, slice 3: the app's own check, turned into a CheckResult the loop can judge - and nothing else can.
// `runCheck` (app3.js) returns one of three shapes and the loop must not guess which: an array of `ERROR ...` lines (failures),
// `[]` (it ran and found nothing), or `null` (it cannot check this project at all). The Python path returns the whole output,
// which can be `['']`. Every shape that is not positively judged here comes out `inconclusive`: a page check can no more produce
// a pass by accident than a test run can.
//
// What this proves: a null check, an empty output and an unexpected shape are never a pass, and the verdict goes through the
// same judge (judgeCounts) every other check uses.
// What this does NOT prove: that the check looked at the right thing - see the spec, 7.7.

import { judgeCounts } from '../quality/index.js';

/** The check's own identity: one executed unit is "the project ran in the sandbox". */
export const V5_CHECK_ID = 'app.output-check';
export const V5_CHECK_KIND = 'click-test';

/**
 * How many requirements a check may state, and how long each may be. A prompt is not a specification document, and a check
 * that pastes a whole manual would push the files out of the request.
 */
export const MAX_MUST = 8;
export const MAX_MUST_CHARS = 200;

/** @param {any} value @returns {string} */
const shown = (value) => (typeof value === 'string' ? value : Object.prototype.toString.call(value));

/**
 * What a passing program has to do, in the check's own words, when the check chose to say it. Not a verdict and not a failure:
 * the requirements the model was never told. Runs #24-#26: the model repaired the line the error named and left the program
 * unable to do the job, and nothing in the prompt said what the job was.
 * @param {any} value @returns {string[]|null}
 */
const statedMust = (value) => {
  if (!Array.isArray(value)) return null;
  const kept = value
    .filter((x) => typeof x === 'string' && x.trim() !== '')
    .map((x) => x.trim().slice(0, MAX_MUST_CHARS))
    .slice(0, MAX_MUST);
  return kept.length ? kept : null;
};

/**
 * @param {any} returned what the app's check returned
 * @param {{id?: string, kind?: string, adapter?: string, source?: string}} [meta]
 * @returns {any} a CheckResult
 */
export function checkResultFromV5(returned, meta) {
  const m = /** @type {any} */ (meta || {});
  const base = {
    id: typeof m.id === 'string' && m.id ? m.id : V5_CHECK_ID,
    kind: typeof m.kind === 'string' && m.kind ? m.kind : V5_CHECK_KIND,
    source: typeof m.source === 'string' && m.source ? m.source : 'declared',
    adapter: typeof m.adapter === 'string' && m.adapter ? m.adapter : 'v5-click-test',
  };
  // The app could not check this project. Not a pass, not a failure to fix: there is nothing to measure.
  if (returned === null || returned === undefined) {
    return { ...base, state: 'not-run', cause: 'no-command-detected', reason: 'the app cannot check this project' };
  }
  // A check may return the errors together with what a passing program has to do. The errors are judged exactly as the plain
  // array form is judged; the statement rides along untouched, or not at all.
  if (returned && typeof returned === 'object' && !Array.isArray(returned) && Array.isArray(returned.errors)) {
    const judged = checkResultFromV5(returned.errors, meta);
    const must = statedMust(returned.must);
    return must ? { ...judged, must } : judged;
  }
  if (!Array.isArray(returned)) {
    return { ...base, state: 'inconclusive', reason: `the app's check returned ${shown(returned)}, which is not a list of errors` };
  }
  // Empty lines are not failures. The Python path returns the whole output, so a silent failure arrives as [''].
  const lines = returned.filter((x) => typeof x === 'string' && x.trim() !== '');
  if (!lines.length) {
    if (returned.length) {
      return { ...base, state: 'inconclusive', reason: 'the check produced no readable error line', counts: { total: returned.length, passed: 0, failed: 0, skipped: returned.length } };
    }
    // `[]` is the app saying "it ran and there were no errors": one executed unit, nothing failed.
    const judged = judgeCounts({ exitCode: 0, counts: { total: 1, passed: 1, failed: 0, skipped: 0 } });
    return { ...base, state: judged.state, reason: judged.reason, exitCode: 0, counts: { unit: 'project run in the sandbox', total: 1, passed: 1, failed: 0, skipped: 0 } };
  }
  const judged = judgeCounts({ exitCode: 1, counts: { total: lines.length, passed: 0, failed: lines.length, skipped: 0 } });
  return {
    ...base,
    state: judged.state,
    reason: judged.reason,
    exitCode: 1,
    counts: { unit: 'error line from the project run', total: lines.length, passed: 0, failed: lines.length, skipped: 0 },
    failures: lines.map((line, i) => ({ id: `error-${i + 1}`, message: line })),
  };
}
