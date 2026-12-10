// P7 slice 6 r1: what a contract code MEANS in plain words, for copy a person reads.
// The rule this module exists for: a capability gap is a property of the model the user installed, and a redirect is a
// refusal this runtime made. Neither is a network failure, and copy must never read them as one - "the daemon is not
// running" is a different sentence, and it sends the user to a different fix. The `category` is the machine-readable part
// (copy switches on it); the `text` is the sentence, and it names the cause, not just the symptom.
// Nothing here invents a state or a code: every code in the contract's table has exactly one entry, and a code the table
// does not hold has no explanation at all (null), so a stray code cannot borrow one.

export const COPY_CATEGORIES = Object.freeze([
  'daemon',       // nothing answered: not running, not healthy, unreadable from the page, or wedged
  'refused',      // this runtime refused: non-loopback, redirect, proxy, bad URL, egress denied, cloud disabled
  'capability',   // the model cannot do it, or did not say whether it can
  'budget',       // the request does not fit the model's context window
  'model',        // the daemon answered with a different model than the one asked for
  'answer',       // an answer arrived but is not usable: empty, cut, unnamed, uncounted
  'cancelled',    // the caller stopped it
  'online',       // the online path: where the fallback sends the request, and how it fails
]);

/** @type {Record<string, {category: string, text: string}>} */
export const EXPLANATIONS = Object.freeze({
  // Nothing answered. These are the only codes that may read as "the daemon is not there".
  E_DAEMON_UNREACHABLE: Object.freeze({ category: 'daemon', text: 'nothing is listening on that local address' }),
  E_HEALTH_FAILED: Object.freeze({ category: 'daemon', text: 'something answered on that local port, but not as a healthy model daemon' }),
  E_CORS: Object.freeze({ category: 'daemon', text: 'the page is not allowed to read the daemon\'s answer (CORS); the daemon may be running, but the browser blocked the read' }),
  E_STREAM_TIMEOUT: Object.freeze({ category: 'daemon', text: 'the daemon did not answer in time; it is slow or wedged, not refusing' }),

  // This runtime refused. A redirect belongs here, never with the "not running" codes.
  E_NO_LOCAL_MODEL: Object.freeze({ category: 'refused', text: 'no local model could be used for this request; this runtime has no cloud fallback' }),
  E_NON_LOOPBACK: Object.freeze({ category: 'refused', text: 'that address is not a literal loopback address, so this runtime refused it before sending anything' }),
  E_REDIRECT: Object.freeze({ category: 'refused', text: 'the daemon answered with a redirect; this runtime refuses to follow it and made no second request' }),
  E_PROXY: Object.freeze({ category: 'refused', text: 'a proxy variable is set, and this runtime refuses to reach a local daemon through a proxy' }),
  E_BAD_URL: Object.freeze({ category: 'refused', text: 'the endpoint address is not usable as given (scheme, port or form)' }),
  E_CLOUD_DISABLED: Object.freeze({ category: 'refused', text: 'a cloud endpoint was asked for; this runtime has no cloud model path' }),
  E_EGRESS_DENIED: Object.freeze({ category: 'refused', text: 'the deny-all transport refused the request, which is what it exists to do' }),

  // The model, not the network.
  E_CAPABILITY_REQUIRED: Object.freeze({ category: 'capability', text: 'the installed model does not declare a capability this request needs; that is a property of the model, not a network problem' }),
  E_CAPABILITY_UNVERIFIED: Object.freeze({ category: 'capability', text: 'the daemon did not say whether the model has the capability this request needs' }),
  E_MODEL_MISMATCH: Object.freeze({ category: 'model', text: 'the daemon answered with a different model than the one asked for' }),
  E_CONTEXT_BUDGET: Object.freeze({ category: 'budget', text: 'the request is larger than the model\'s context window, so it was refused before anything was sent' }),

  // An answer arrived, but it is not usable as it stands.
  E_EMPTY_ANSWER: Object.freeze({ category: 'answer', text: 'the model answered with an empty message, which is not an answer' }),
  E_TRUNCATED: Object.freeze({ category: 'answer', text: 'the answer looks cut off, so it is not treated as complete' }),
  E_NO_MODEL_ID: Object.freeze({ category: 'answer', text: 'the daemon did not say which model answered' }),
  E_NO_USAGE: Object.freeze({ category: 'answer', text: 'the daemon reported no token counts, so the answer could not be checked for truncation' }),

  // The online path: the fallback's own refusals and failures. Never read as a local daemon problem.
  E_ONLINE_HOST_REFUSED: Object.freeze({ category: 'refused', text: 'the online address is not in the fixed provider set, so this runtime refused it before sending anything; use one of the providers the app lists' }),
  E_ONLINE_UNAVAILABLE: Object.freeze({ category: 'online', text: 'the online provider did not answer usefully: it was unreachable, it refused the request, or its free quota is used up for now. Wait for the free limit to reset, switch to another provider, or use a local model' }),

  // The caller stopped it.
  E_CANCELLED: Object.freeze({ category: 'cancelled', text: 'the request was cancelled before it finished' }),
});

/**
 * @param {unknown} code
 * @returns {{code: string, category: string, text: string} | null}
 */
export function explainCode(code) {
  const key = typeof code === 'string' ? code.trim() : '';
  const entry = Object.prototype.hasOwnProperty.call(EXPLANATIONS, key) ? EXPLANATIONS[key] : null;
  if (!entry) return null;
  return { code: key, category: entry.category, text: entry.text };
}

/**
 * One attempt, as the gateway records it, in plain words. An attempt carries a code and a state; a code wins, because a
 * state alone cannot say why. Unknown codes get a neutral sentence rather than an invented cause.
 * @param {{kind?: string, step?: string, code?: string|null, state?: string}} attempt
 * @returns {{kind: string, step: string, code: string|null, category: string, text: string}}
 */
export function explainAttempt(attempt) {
  const a = attempt || {};
  const code = typeof a.code === 'string' && a.code.trim() !== '' ? a.code.trim() : null;
  const known = code ? explainCode(code) : null;
  return {
    kind: String(a.kind || ''),
    step: String(a.step || ''),
    code,
    category: known ? known.category : 'unknown',
    text: known ? known.text : 'that attempt failed and the runtime has no plain description for its code',
  };
}
