// P7 slice 9a (ADR-P7-09): the online fallback wrapper.
// What this proves: the mode decides everything, the ordered rule classifies a local failure from the MEASURED shapes the
// gateway returns (the aggregate `E_NO_LOCAL_MODEL` carries the real cause only in its attempt trail), a guard's refusal is
// never a reason to go online, a caller cancel never falls back, and in `local-only` mode nothing online is even built.
// What this does NOT prove: that the online provider is reachable, honest or free (slice 9b), or that the daemon is honest
// (M7). The gateway itself is unchanged and still has no cloud branch: the fallback lives here, around it.

import { refused, unavailable } from './contract.js';

/** The three modes. `local-only` is today's behaviour; `fallback-online` is what the user asked for. */
export const MODES = Object.freeze(['local-only', 'fallback-online', 'online-only']);
export const MODE_KEY = 'forge.model.mode';
export const DEFAULT_PROBE_INTERVAL_MS = 60000;

/**
 * Refusals THIS RUNTIME made. If one of these is anywhere in the trail, the local path refused for a security reason and
 * going online would defeat the guard that refused. They win over every availability cause.
 */
export const SECURITY_REFUSALS = Object.freeze([
  'E_REDIRECT', 'E_NON_LOOPBACK', 'E_EGRESS_DENIED', 'E_PROXY', 'E_BAD_URL', 'E_CLOUD_DISABLED',
]);

/** The causes that mean the local model STOPPED: the only ones that may spend an external call automatically. */
export const LOCAL_STOPPED = Object.freeze(['E_DAEMON_UNREACHABLE', 'E_HEALTH_FAILED', 'E_CORS']);

/** Specific top-level codes that rule their own case, with the reason they never fall back. */
const SPECIFIC_NEVER = Object.freeze({
  E_CANCELLED: 'the caller cancelled the request',
  E_CAPABILITY_REQUIRED: 'the installed model lacks a capability this request needs',
  E_CAPABILITY_UNVERIFIED: 'the daemon did not say whether the model has the capability',
  E_CONTEXT_BUDGET: 'the request does not fit the local model window',
  E_MODEL_MISMATCH: 'the daemon answered with a different model than the one asked for',
  E_EMPTY_ANSWER: 'the local model answered with an empty message',
  E_TRUNCATED: 'the local answer looks cut off',
  E_NO_MODEL_ID: 'the daemon did not say which model answered',
  E_NO_USAGE: 'the daemon reported no token counts',
});

/**
 * @param {any} store a localStorage-like object (getItem), or null
 * @returns {'local-only'|'fallback-online'|'online-only'}
 */
export function readMode(store) {
  let raw = null;
  try {
    const s = store || null;
    raw = s && typeof s.getItem === 'function' ? s.getItem(MODE_KEY) : null;
  } catch {
    raw = null; // a store that throws is a store that says nothing: fall back to the safe mode
  }
  const value = typeof raw === 'string' ? raw.trim() : '';
  return MODES.includes(value) ? /** @type {any} */ (value) : 'local-only';
}

/**
 * The ordered rule, first match wins. Anything unrecognised means NO external attempt: the default is fail-closed, because
 * the default spends money and sends the user's words off the machine.
 * @param {any} result the gateway's result
 * @returns {{fallback: boolean, cause: string|null, why: string}}
 */
export function classifyLocalResult(result) {
  const r = result || {};
  const code = typeof r.code === 'string' && r.code.trim() !== '' ? r.code.trim() : null;
  const trail = Array.isArray(r.attempts) ? r.attempts : [];
  const trailCodes = trail.map((a) => (a && typeof a.code === 'string' ? a.code : null)).filter(Boolean);

  if (r.state === 'served') return { fallback: false, cause: null, why: 'the local model answered' };

  // A cancel is the TOP-LEVEL code with an empty trail. A trail `E_CANCELLED` under `E_STREAM_TIMEOUT` is the adapter's own
  // deadline (measured: a wedged daemon reports exactly that), and reading it as a cancel would strand the user on a daemon
  // that stopped answering.
  if (code === 'E_CANCELLED') return { fallback: false, cause: 'E_CANCELLED', why: 'the caller cancelled the request' };
  if (code === 'E_STREAM_TIMEOUT') return { fallback: true, cause: 'E_STREAM_TIMEOUT', why: 'the local daemon did not answer in time' };

  if (code === 'E_NO_LOCAL_MODEL') {
    const security = trailCodes.find((c) => SECURITY_REFUSALS.includes(c));
    if (security) return { fallback: false, cause: security, why: `the local path refused with ${security}, which is a guard and not a stop` };
    const stopped = trailCodes.find((c) => LOCAL_STOPPED.includes(c));
    if (stopped) return { fallback: true, cause: stopped, why: 'the local model is not usable' };
    return { fallback: false, cause: code, why: 'the local endpoints answered but none was usable for this request' };
  }

  if (code && Object.prototype.hasOwnProperty.call(SPECIFIC_NEVER, code)) {
    return { fallback: false, cause: code, why: SPECIFIC_NEVER[code] };
  }
  return { fallback: false, cause: code, why: 'unrecognised local result: no external attempt is spent on it' };
}

/** @param {unknown} value @returns {string} */
function isoOrUnknown(value) {
  try {
    return new Date(Number(value)).toISOString();
  } catch {
    return 'unknown';
  }
}

/**
 * @param {{gateway: {invoke: Function}, onlineFactory?: () => {invoke: Function, provider?: string, model?: string},
 *   store?: any, now?: () => number, probeIntervalMs?: number, healthProbe?: () => Promise<boolean>}} input
 */
export function createFallback(input) {
  const f = /** @type {any} */ (input || {});
  const gateway = f.gateway;
  if (!gateway || typeof gateway.invoke !== 'function') {
    throw new Error('model fallback: a gateway is required (the fallback wraps the gateway, it does not replace it)');
  }
  const onlineFactory = typeof f.onlineFactory === 'function' ? f.onlineFactory : null;
  const store = f.store || null;
  const now = typeof f.now === 'function' ? f.now : () => Date.now();
  const probeIntervalMs = Number.isFinite(Number(f.probeIntervalMs)) && Number(f.probeIntervalMs) > 0
    ? Number(f.probeIntervalMs)
    : DEFAULT_PROBE_INTERVAL_MS;
  const healthProbe = typeof f.healthProbe === 'function' ? f.healthProbe : null;

  const state = { downSince: null, lastProbeAt: null, onlineCalls: 0, localCalls: 0, onlineBuilt: false };
  /** @type {{invoke: Function, provider?: string, model?: string}|null} */
  let online = null;

  function onlineOnce() {
    if (online) return online;
    if (!onlineFactory) return null;
    online = onlineFactory() || null;
    state.onlineBuilt = online !== null;
    return online;
  }

  /**
   * One online attempt. No provider configured is a refusal, never a silent no-op; the caller's own result is returned
   * untouched when nothing online can be tried.
   * @param {any} onlineCall
   * @param {any[]} localTrail
   * @param {string|null} cause
   */
  async function goOnline(onlineCall, localTrail, cause) {
    let provider = null;
    try {
      provider = onlineOnce();
    } catch (err) {
      const name = String((err && /** @type {any} */ (err).name) || 'Error');
      return unavailable('E_ONLINE_UNAVAILABLE',
        `the online provider could not be set up (${name}); nothing was sent`,
        { attempts: localTrail, localStopped: cause, via: { where: 'online', provider: null, model: null } });
    }
    if (!provider || typeof provider.invoke !== 'function') {
      // Reachable only from online-only: the fallback-online path checks for a provider BEFORE marking anything down, so a
      // missing provider there returns the local result instead of reaching this branch.
      return refused('E_CLOUD_DISABLED',
        'online fallback is on but no online provider is configured, so nothing was sent; this is not a local failure',
        { attempts: localTrail, localStopped: cause, via: { where: 'online', provider: null, model: null } });
    }
    state.onlineCalls += 1;
    let result;
    try {
      result = await provider.invoke(onlineCall);
    } catch (err) {
      // A provider that throws is an online failure with both attempts on the record - never an unhandled rejection, and
      // never a reason that echoes what the provider sent back.
      const name = String((err && /** @type {any} */ (err).name) || 'Error');
      return unavailable('E_ONLINE_UNAVAILABLE',
        `the online provider failed while answering (${name}); nothing was retried`,
        { attempts: localTrail, localStopped: cause, via: { where: 'online', provider: provider.provider || null, model: null } });
    }
    const r = result || {};
    const trail = [...localTrail, ...(Array.isArray(r.attempts) ? r.attempts : [])];
    // Both attempts, in order, on one result: a local stop followed by an online failure must never read as a plain local
    // failure, and never as an empty answer.
    return Object.freeze({
      ...r,
      attempts: trail,
      localStopped: cause,
      // via.model names what actually answered: a served model id, never the configured one.
      via: { where: 'online', provider: r.provider || provider.provider || null, model: typeof r.servedModelId === 'string' && r.servedModelId ? r.servedModelId : null },
    });
  }

  async function invoke(call) {
    const mode = readMode(store);

    if (mode === 'local-only') {
      // Nothing online is constructed, no key is read, no factory is called: the inertness this mode promises.
      state.localCalls += 1;
      return gateway.invoke(call);
    }

    if (mode === 'online-only') {
      // The mirror: local is skipped entirely and the skip is on the record.
      const skipTrail = [{ kind: 'local', step: 'skip', state: 'skipped', code: null }];
      const result = await goOnline(call, skipTrail, 'online-only');
      return Object.freeze({ ...result, localSkipped: 'online-only' });
    }

    // fallback-online
    if (state.downSince !== null && !healthProbe && now() - state.downSince >= probeIntervalMs) {
      // No probe was injected: the down state expires on the same interval instead of lasting the session, so the local
      // model is retried on a timer rather than abandoned (design review 3, F1b).
      state.downSince = null;
    }
    if (state.downSince !== null) {
      const due = state.lastProbeAt === null || now() - state.lastProbeAt >= probeIntervalMs;
      if (healthProbe && due) {
        state.lastProbeAt = now();
        let healthy = false;
        try {
          healthy = (await healthProbe()) === true;
        } catch {
          healthy = false; // a probe that throws is a probe that says nothing: the endpoint stays down
        }
        if (healthy) state.downSince = null;
      }
    }
    if (state.downSince !== null) {
      const skipTrail = [{ kind: 'local', step: 'skip', state: 'skipped', code: null, note: `local skipped: down since ${isoOrUnknown(state.downSince)}` }];
      return goOnline(call, skipTrail, 'local-down');
    }

    state.localCalls += 1;
    const local = await gateway.invoke(call);
    const verdict = classifyLocalResult(local);
    if (!verdict.fallback) return local;
    // Falling back is only possible when an online side exists. With none configured the local result is returned with a
    // reason saying why nothing else happened, and the endpoint is NOT marked down: marking it down would disable the only
    // working path for the rest of the session (design review 3, F1a).
    const localTrail = Array.isArray(local && local.attempts) ? local.attempts : [];
    let provider = null;
    let setupError = null;
    try {
      provider = onlineOnce();
    } catch (err) {
      // A factory that throws is an online failure, not an absent provider: it gets its own contract result with both
      // attempts on the record instead of being folded into "nothing configured" (design review 3, F2).
      setupError = err;
    }
    if (setupError) {
      const name = String((setupError && /** @type {any} */ (setupError).name) || 'Error');
      return unavailable('E_ONLINE_UNAVAILABLE',
        `the online provider could not be set up (${name}); nothing was sent`,
        { attempts: localTrail, localStopped: verdict.cause, via: { where: 'online', provider: null, model: null } });
    }
    if (!provider || typeof provider.invoke !== 'function') {
      return Object.freeze({
        ...local,
        reason: `${local.reason}; online fallback is on but no online provider is configured, so nothing else was tried`,
        fallbackUnavailable: 'no provider configured',
      });
    }
    state.downSince = now();
    return goOnline(call, localTrail, verdict.cause);
  }

  return Object.freeze({
    mode: () => readMode(store),
    state: () => Object.freeze({
      downSince: state.downSince,
      onlineCalls: state.onlineCalls,
      localCalls: state.localCalls,
      onlineBuilt: state.onlineBuilt,
      probeIntervalMs,
    }),
    invoke,
  });
}
