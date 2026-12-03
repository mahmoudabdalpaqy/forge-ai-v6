// D8: what the app may do about a stopped move on its own at open, and nothing more.
// Only state 5 without a failed attempt is finished unattended: the cutover is recorded, so the callback is never called again.
// Every other stopped state waits for the person (4 continue, 4/unsure and 16 start over, 6 continue). A resume that does not
// finish is remembered for this session as `resumeFailed`, so the next decision says so and saves nothing, instead of retrying in a loop.
import { decideStepStore } from './step-store-states.js';

/**
 * @param {{facts: any, run: (opts: {unattended: true}) => Promise<any>}} input `facts` as read at open; `run` is the caller's runFold call
 * @returns {Promise<{attempted: boolean, result: any|null, resumeFailed: boolean}>}
 */
export async function resumeAtOpen(input) {
  const { facts, run } = input;
  const d = decideStepStore(facts);
  if (d.state !== 5 || d.variant !== null || d.action !== 'resume') return { attempted: false, result: null, resumeFailed: false };
  let result; let threw = false;
  try { result = await run({ unattended: true }); } catch (e) { threw = true; result = { state: 'refused', reason: 'fold-threw', error: e }; }
  return { attempted: true, result, resumeFailed: threw || !result || result.state !== 'done' };
}
