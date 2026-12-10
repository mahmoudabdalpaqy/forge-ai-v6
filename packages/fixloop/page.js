// P7 post-10, idea 2, slice 3: the loop as the page uses it - one offer, one run, one snapshot.
// The page's check returns V5's own shape, so this wraps it through checkResultFromV5; the write goes through the applier the
// caller built over the guarded runtime; and before the FIRST write of a run it takes exactly one snapshot of the whole project,
// the unit the app's Undo already works in. Nothing here starts on its own: offer() draws a question and does nothing else.
//
// What this proves: no run without a failing check, no snapshot per attempt, and no write before the snapshot.
// What this does NOT prove: that the check or the proposal is right - see the spec, 7.7.

import { runFixLoop, GUARDED_APPLY, isGuardedApply, MAX_ATTEMPTS } from './loop.js';
import { checkResultFromV5 } from './check-result.js';
import { fixLoopLines, fixLoopText, fixLoopAttemptLines } from './counter.js';
import { t } from '../tool-runtime/strings.js';
import { FIX_CALL_MS } from './propose.js';

// The clocks the page runs the loop under when nobody says otherwise: one fix-sized model call plus the check around it, and
// room for two such attempts. Sizing these is the page's job because the page is what knows it is driving a whole-project fix.
export const FIX_ATTEMPT_MS = FIX_CALL_MS + 60_000;
export const FIX_TOTAL_MS = FIX_ATTEMPT_MS * 2 + 60_000;

/**
 * @param {{check: Function, propose: Function, apply: any, snapshot: Function, lang?: string, loop?: Function,
 *   attemptMs?: number, totalMs?: number, maxAttempts?: number, now?: Function, onProgress?: Function}} input
 */
export function createPageFixLoop(input) {
  const i = /** @type {any} */ (input || {});
  if (typeof i.check !== 'function') throw new Error('fixloop page: a check is required');
  if (typeof i.propose !== 'function') throw new Error('fixloop page: a proposer is required');
  if (typeof i.snapshot !== 'function') throw new Error('fixloop page: a snapshot is required');
  // The wrapper below marks its applier guarded, so the applier it wraps must ALREADY be the guarded one: otherwise this module
  // would launder a plain write into the loop's write path.
  if (!isGuardedApply(i.apply)) throw new Error('fixloop page: the applier must be the guarded write path');
  const run = typeof i.loop === 'function' ? i.loop : runFixLoop;
  const lang = typeof i.lang === 'string' ? i.lang : 'ar';
  // The limit is announced BEFORE the run, in the question itself: a person deciding whether to spend their model calls on a
  // fix is entitled to know how many attempts it will take at most. The loop clamps to the same range, so this is the number
  // the run will actually use.
  const announcedMax = Number.isInteger(i.maxAttempts) && i.maxAttempts > 0 ? Math.min(i.maxAttempts, MAX_ATTEMPTS) : MAX_ATTEMPTS;
  let lastCheck = null;
  let lastRun = null;

  /** The applier, with exactly one snapshot taken before its first write of this run. */
  const snapshotOnce = () => {
    let taken = false;
    let snapshotError = null;
    const applier = {
      [GUARDED_APPLY]: true,
      toolId: i.apply.toolId,
      async write(patch, meta) {
        if (snapshotError) throw snapshotError;
        if (!taken) {
          taken = true;
          try {
            await i.snapshot();
          } catch (e) {
            // A run with no snapshot would write with no way back: the write is refused instead.
            snapshotError = new Error(`the project could not be snapshotted before the write: ${e && e.message ? e.message : String(e)}`);
            throw snapshotError;
          }
        }
        return i.apply.write(patch, meta);
      },
    };
    return Object.freeze(applier);
  };

  return Object.freeze({
    /** The app's own check result. It is the only thing that can make an offer appear. */
    afterCheck(returned) {
      // A check that already speaks the quality vocabulary - the page gate does - is passed through untouched, the same rule
      // run()'s check follows. Mapping it a second time would turn a measured failure into "the check returned [object
      // Object]", which is not a failure the loop may offer to fix, so a failing gate would offer nothing at all.
      lastCheck = returned && typeof returned === 'object' && !Array.isArray(returned) && typeof returned.state === 'string'
        ? returned
        : checkResultFromV5(returned);
      return lastCheck.state === 'fail';
    },
    /** True when the last check failed and a run is therefore on offer. */
    offered() {
      return !!(lastCheck && lastCheck.state === 'fail');
    },
    /** The question, in the page's language. Null when there is nothing to offer. */
    offer() {
      return lastCheck && lastCheck.state === 'fail' ? t(lang, 'fixloop.offer', { max: announcedMax }) : null;
    },
    /** One run. Refuses to start when the last check did not fail. */
    async run(opts) {
      const o = /** @type {any} */ (opts || {});
      if (!lastCheck || lastCheck.state !== 'fail') {
        return Object.freeze({ started: false, why: 'there is no failing check to fix', result: null, lines: [], text: '' });
      }
      const result = await run({
        check: async (ctx) => {
          const returned = await i.check(ctx);
          // A check that already speaks the quality vocabulary is passed through; V5's arrays and nulls are mapped.
          const mapped = returned && typeof returned === 'object' && !Array.isArray(returned) && typeof returned.state === 'string'
            ? returned
            : checkResultFromV5(returned);
          lastCheck = mapped;
          return mapped;
        },
        propose: i.propose,
        apply: snapshotOnce(),
        maxAttempts: o.maxAttempts,
        // The run's own clocks win, then the ones the page loop was built with: a caller sets them once.
        attemptMs: o.attemptMs || i.attemptMs,
        totalMs: o.totalMs || i.totalMs,
        now: i.now,
        // The caller's listener, so a panel can say which attempt is running; the page adds nothing of its own.
        onProgress: typeof o.onProgress === 'function' ? o.onProgress : i.onProgress,
      });
      lastRun = result;
      return Object.freeze({
        started: true,
        result,
        lines: Object.freeze(fixLoopLines(result, lang)),
        // What each attempt wrote and what the check said at the end of it, so the panel can show the run attempt by attempt.
        attemptLines: Object.freeze(fixLoopAttemptLines(result, lang)),
        text: fixLoopText(result, lang),
      });
    },
    last() {
      return lastRun;
    },
    lastCheck() {
      return lastCheck;
    },
  });
}
