// P7 slice 1 (ADR-P7-01): the local model runtime contract.
// Four states, ONE closed code table, and constructors that cannot produce a result outside it.
// What this proves: a caller cannot receive a bare answer, and nothing can claim to be `served` without the facts that
// make "served" meaningful (endpoint, requested model, served model, non-empty content). What it does NOT prove: that
// any of it is enforced on a live call - transports and adapters are slices 2-5.

export const STATES = Object.freeze(['served', 'refused', 'unavailable', 'unverified']);

/**
 * The one code table (ADR-P7-01, review R2). Every non-served result carries exactly one of these; `unavailable`
 * carries one too. A code outside this table cannot be constructed.
 */
export const CODES = Object.freeze({
  refused: Object.freeze(['E_NO_LOCAL_MODEL', 'E_NON_LOOPBACK', 'E_REDIRECT', 'E_PROXY', 'E_BAD_URL', 'E_CLOUD_DISABLED',
    'E_CONTEXT_BUDGET', 'E_MODEL_MISMATCH', 'E_CANCELLED', 'E_EGRESS_DENIED', 'E_CAPABILITY_REQUIRED',
    'E_ONLINE_HOST_REFUSED']),
  unavailable: Object.freeze(['E_DAEMON_UNREACHABLE', 'E_HEALTH_FAILED', 'E_CORS', 'E_STREAM_TIMEOUT', 'E_ONLINE_UNAVAILABLE']),
  unverified: Object.freeze(['E_EMPTY_ANSWER', 'E_TRUNCATED', 'E_NO_MODEL_ID', 'E_NO_USAGE', 'E_CAPABILITY_UNVERIFIED']),
});

export const ALL_CODES = Object.freeze([...CODES.refused, ...CODES.unavailable, ...CODES.unverified]);

/**
 * The state a code belongs to, or null when the table does not hold it.
 * @param {string} code
 * @returns {string|null}
 */
export function stateOfCode(code) {
  for (const state of Object.keys(CODES)) if (CODES[state].includes(code)) return state;
  return null;
}

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {string}
 */
function requireText(value, what) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`model contract: ${what} is required`);
  return value;
}

/**
 * @param {string} state
 * @param {string} code
 * @param {string} reason
 * @param {Record<string, unknown>} [extra]
 */
function nonServed(state, code, reason, extra) {
  const belongs = stateOfCode(code);
  if (belongs !== state) throw new Error(`model contract: ${String(code)} is not a ${state} code (table says ${belongs || 'nothing'})`);
  requireText(reason, 'a reason');
  // Reserved fields LAST: an adapter that spreads a daemon or HTTP error body into `extra` (OpenAI-compatible bodies
  // carry a `code`) must not be able to override the state, the code or the reason.
  return Object.freeze({ ...(extra || {}), state, code, reason });
}

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
export function refused(code, reason, extra) { return nonServed('refused', code, reason, extra); }

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
export function unavailable(code, reason, extra) { return nonServed('unavailable', code, reason, extra); }

/** @param {string} code @param {string} reason @param {Record<string, unknown>} [extra] */
export function unverified(code, reason, extra) { return nonServed('unverified', code, reason, extra); }

/**
 * A model answered on loopback. An empty answer is not servable: it is E_EMPTY_ANSWER (unverified).
 * @param {{endpoint: string, requestedModelId: string, servedModelId: string, content: string, usage?: unknown}} fields
 */
export function served(fields) {
  const f = /** @type {any} */ (fields || {});
  const endpoint = requireText(f.endpoint, 'the endpoint');
  const requestedModelId = requireText(f.requestedModelId, 'the requested model id');
  const servedModelId = requireText(f.servedModelId, 'the served model id');
  if (typeof f.content !== 'string' || f.content.trim() === '') {
    throw new Error('model contract: a served result needs non-empty content (an empty answer is E_EMPTY_ANSWER)');
  }
  return Object.freeze({ state: 'served', code: null, reason: null, endpoint, requestedModelId, servedModelId, content: f.content, usage: f.usage ?? null });
}

/**
 * @param {unknown} result
 * @returns {boolean} true only for a result this contract could have produced
 */
export function isResult(result) {
  if (!result || typeof result !== 'object') return false;
  const r = /** @type {Record<string, any>} */ (result);
  if (!STATES.includes(r.state)) return false;
  if (r.state === 'served') {
    return r.code === null && typeof r.endpoint === 'string' && typeof r.requestedModelId === 'string'
      && typeof r.servedModelId === 'string' && typeof r.content === 'string' && r.content.trim() !== '';
  }
  return typeof r.code === 'string' && stateOfCode(r.code) === r.state && typeof r.reason === 'string' && r.reason.trim() !== '';
}
