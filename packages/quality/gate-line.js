// What the app is allowed to say after the V5 gate ran, decided by what the gate actually did.
//
// Runs 47652633806 and 47652639003 are why this exists. Forge wrote vpn/socks5.py; the app then said "Gate passed: the
// change ran clean on a temporary copy before being written." The gate had run nothing at all: its runtime check knows an
// index.html (page error check) and a root main.py (Pyodide run), and a nested .py file matches neither, so runCheck
// returned null and the gate reported a pass. Both programs then failed their own probe 3 of 3 - one reset every
// connection, one answered CONNECT with "address type not supported".
//
// So the sentence has three true forms and no fourth: it ran and reported no error (which is still not a check that the
// change does what was asked), nothing could be run (syntax only), or it failed - and a failure before anything ran is not
// a failure "on a temporary copy" either.

/**
 * @param {{errs?: unknown[], ran?: 'runtime'|'none'}|undefined} outcome what the gate did: the errors it found, and whether
 *   a runtime check actually ran. An unknown or missing `ran` is treated as nothing run, never as a run.
 * @returns {string} the lead sentence the app may show, true in every state that produces it
 */
export function gateLine(outcome) {
  const errs = outcome && Array.isArray(outcome.errs) ? outcome.errs : [];
  const ran = !!outcome && outcome.ran === 'runtime';
  if (errs.length) {
    return ran
      ? '🧪 Gate: the change fails on a temporary copy.'
      : '🧪 Gate: the change has an error before anything was written.';
  }
  if (ran) {
    return '🧪 Gate passed: the file ran on a temporary copy and reported no error. That is not a check that it does what you asked.';
  }
  return '🧪 Gate: syntax checked only. Nothing in this change could be run on a temporary copy, so nothing here says it works.';
}
