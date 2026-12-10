// P7 post-10, idea 2, slice 2: what the loop says to a person - "attempt 2 of 3", why it stopped, what is still failing,
// and whether the changes made so far are still on disk - in Arabic and English, from the string table the panel already
// uses. This module draws nothing: it returns plain lines that the panel sets with textContent and that chat can show as text.
//
// What this proves: every stop reason has a sentence in both languages, and the sentence about changes follows what the loop
// actually did (a write that landed is reported as landed, whatever stopped the loop afterwards).
// What this does NOT prove: that the loop is reachable from the page yet - the page wiring is a later slice.

import { t } from '../tool-runtime/strings.js';
import { TIMEOUT_REASON } from './propose.js';
import { APPROVAL_REASON, REFUSED_REASON } from './apply.js';
import { MAX_ATTEMPTS, NO_PROPOSER, STOPPED } from './loop.js';
import { failingUnits } from './digest.js';

/** The stop reasons that have their own sentence. `error` and a refusal with its own reason speak in the loop's own words. */
const STOP_KEYS = Object.freeze({
  pass: 'fixloop.stopped.pass',
  max: 'fixloop.stopped.max',
  repeated: 'fixloop.stopped.repeated',
  budget: 'fixloop.stopped.budget',
  inconclusive: 'fixloop.stopped.inconclusive',
});

/** The steps the loop reports, and the sentence for each. A step with no sentence here says nothing at all. */
const PROGRESS_KEYS = Object.freeze({
  check: 'fixloop.progress.check',
  propose: 'fixloop.progress.propose',
  apply: 'fixloop.progress.apply',
  waiting: 'fixloop.progress.waiting',
});

/**
 * The line a panel shows while a run is in flight: which attempt, and what it is doing right now.
 * @param {string} lang
 * @param {{attempt?: number, maxAttempts?: number, step?: string}|null} progress the loop's own onProgress event
 * @returns {string} the sentence, or '' for a step this module has no sentence for
 */
export function fixLoopProgressLine(lang, progress) {
  const p = progress && typeof progress === 'object' ? progress : {};
  const key = PROGRESS_KEYS[p.step];
  if (!key) return '';
  const n = Number.isInteger(p.attempt) && p.attempt > 0 ? p.attempt : 1;
  const max = Number.isInteger(p.maxAttempts) && p.maxAttempts > 0 ? p.maxAttempts : MAX_ATTEMPTS;
  return t(lang, key, { n, max });
}

/**
 * The line under a step that is still running: how long it has been going, in seconds. Elapsed time is a fact; nothing here
 * guesses how much longer it will take.
 * @param {string} lang @param {number} seconds @returns {string}
 */
export function fixLoopElapsedLine(lang, seconds) {
  const n = Number(seconds);
  const s = Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
  return t(lang, 'fixloop.progress.elapsed', { s });
}

/** @param {any} result @returns {number} */
function maxOf(result) {
  const max = result && result.maxAttempts;
  return Number.isInteger(max) && max > 0 ? max : 0;
}

/** @param {any} result @returns {any[]} */
function attemptsOf(result) {
  return result && Array.isArray(result.attempts) ? result.attempts : [];
}

/**
 * "Attempt 2 of 3", for the attempt that just ran. The max comes from the loop's own result, never from a literal here.
 * @param {any} result @param {string} lang @returns {string|null}
 */
export function attemptLabel(result, lang) {
  const attempts = attemptsOf(result);
  const max = maxOf(result);
  if (!attempts.length || !max) return null;
  return t(lang, 'fixloop.attempt', { n: attempts.length, max });
}

/**
 * Why the loop stopped, in one sentence. A refusal says what refused: an unavailable proposer has its own sentence, and any
 * other refusal keeps its own reason rather than being flattened into a code.
 * @param {any} result @param {string} lang @returns {string}
 */
export function stopLabel(result, lang) {
  const stopped = result && result.stopped;
  if (!STOPPED.includes(stopped)) throw new Error(`fixloop counter: ${JSON.stringify(stopped)} is not a stop reason`);
  if (stopped === 'refused') {
    const reason = typeof result.reason === 'string' ? result.reason : '';
    // "No model can propose" has its own sentence. Every other refusal - the guard's, the project's, the payload's - is wrapped
    // in a translated line and keeps its own words after it: the wrapper says what kind of thing happened, the reason says which.
    // The applier's own refusal has its own sentence: it is the one refusal that is a person's answer, and wrapping it would
    // put the applier's English constant inside an Arabic line (run #25).
    if (reason === REFUSED_REASON) return t(lang, 'fixloop.refused.inPanel');
    if (reason === TIMEOUT_REASON) return t(lang, 'fixloop.refused.timeout');
    if (reason === NO_PROPOSER || !reason) return t(lang, 'fixloop.refused.noModel');
    return t(lang, 'fixloop.refused.withReason', { reason });
  }
  // A write the app has queued for a person's permission is a wait, not a fault: its own sentence, and the sentence names the
  // control that is already on the panel. Nobody has to guess what to press or whether the app is broken.
  if (result && result.reason === APPROVAL_REASON) return t(lang, 'fixloop.stopped.needsApproval');
  const key = STOP_KEYS[stopped];
  // A reason with no sentence of its own (error) is shown as the loop wrote it: a code a person cannot read is worse than
  // the sentence the loop already produced.
  if (!key) return typeof result.reason === 'string' && result.reason ? result.reason : stopped;
  return t(lang, key, { max: maxOf(result) });
}

/** What is still failing, from the last check result the loop kept. */
function stillFailing(result, lang) {
  const units = failingUnits(result && result.final).map((u) => u.id).slice(0, 5);
  if (!units.length) return null;
  return t(lang, 'fixloop.stillFailing', { ids: units.join(', ') });
}

/**
 * The lines a person reads about one run, in order: the attempt, why it stopped, what still fails, and what happened to the
 * files. The changes line follows the WRITE, not the stop reason: an attempt that overran its time cap still wrote its patch,
 * so a budget stop must never read as "nothing changed".
 * @param {any} result @param {string} lang @returns {string[]}
 */
export function fixLoopLines(result, lang) {
  if (!result || typeof result !== 'object') throw new Error('fixloop counter: a loop result is required');
  const lines = [];
  const attempt = attemptLabel(result, lang);
  if (attempt) lines.push(attempt);
  lines.push(stopLabel(result, lang));
  if (result.stopped !== 'pass') {
    const failing = stillFailing(result, lang);
    if (failing) lines.push(failing);
  }
  // The sentence is about every write this run made, not about the last attempt: attempt 1 can fail and write, attempt 2 pass
  // and write nothing, and the files on disk are still attempt 1's. Attributing it to "the last attempt" would be false there,
  // and false again when a later write is refused.
  const wrote = attemptsOf(result).some((a) => a && Array.isArray(a.written) && a.written.length > 0);
  if (wrote) lines.push(t(lang, 'fixloop.changes.kept'));
  return lines;
}

/**
 * One line per attempt, in order: which attempt, what it wrote, and what the check said at the end of it. A person reading a
 * run needs the two halves together - "changed something" and "the gate now says this" - or a run that wrote a fix and still
 * fails reads the same as one that wrote nothing.
 * @param {any} result @param {string} lang @returns {string[]}
 */
export function fixLoopAttemptLines(result, lang) {
  const attempts = attemptsOf(result);
  const max = maxOf(result) || attempts.length;
  const out = [];
  for (const a of attempts) {
    const n = Number.isInteger(a && a.attempt) ? a.attempt : out.length + 1;
    // What the check said, in its own words: the probe's sentence when the gate ran, the loop's reason when it did not.
    const said = a && a.result && typeof a.result.reason === 'string' && a.result.reason ? a.result.reason : '';
    const wrote = a && Array.isArray(a.written) ? a.written : [];
    out.push(wrote.length
      ? t(lang, 'fixloop.attemptLine', { n, max, files: wrote.join(', '), said })
      : t(lang, 'fixloop.attemptLine.wroteNothing', { n, max, said }));
  }
  return out;
}

/** The same lines as one block of text, for chat. */
export function fixLoopText(result, lang) {
  return fixLoopLines(result, lang).join('\n');
}
