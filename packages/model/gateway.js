// P7 slice 5 (design slice 5; ADR-P7-01, ADR-P7-04, ADR-P7-07): the V6 model gateway.
// What this proves: every answer the app can receive is one of the four contract states and is produced here; the gateway
// tries only the local endpoints it was given, in order, with no cloud adapter, no consent flag and no fallback; a model
// that is not the one asked for is refused; an empty or cut answer is never served; and the gateway's OWN timeout is
// reported as an unavailable daemon, not as a policy refusal. What this does NOT prove: that the daemon is honest (M7),
// or that a model is any good. There is no content policy here and no refusal template: the prompt goes out unchanged
// and whatever the model answers comes back unchanged (ADR-P7-07).

import { served, refused, unavailable, unverified } from './contract.js';
import { createOllamaAdapter, createLmStudioAdapter, requireCapabilities } from './adapters.js';
import { resolveProfile, planChatRequest, checkTruncation, checkModelIdentity, LOCAL_PROFILE_ID } from './profiles.js';
import { explainAttempt } from './explain.js';

/** The only kinds this gateway knows. There is no cloud kind to name, which is what makes a cloud branch impossible. */
export const LOCAL_KINDS = Object.freeze(['ollama', 'lmstudio']);
export const DEFAULT_ENDPOINTS = Object.freeze([
  Object.freeze({ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434' }),
  Object.freeze({ kind: 'lmstudio', baseUrl: 'http://127.0.0.1:1234' }),
]);
export const DEFAULT_TIMEOUT_MS = 120000;

/**
 * @param {string} kind
 * @param {{transport: any, baseUrl: string, timeoutMs: number}} deps
 */
function buildAdapter(kind, deps) {
  return kind === 'ollama' ? createOllamaAdapter(deps) : createLmStudioAdapter(deps);
}

/**
 * @param {{transport?: any, endpoints?: {kind: string, baseUrl: string}[], timeoutMs?: number, profileId?: string,
 *   aliases?: string[], requiredCapabilities?: string[]}} [input]
 */
export function createGateway(input) {
  const f = input || {};
  const transport = f.transport;
  if (!transport || typeof transport.request !== 'function') {
    throw new Error('model gateway: a transport is required (the gateway never calls fetch itself)');
  }
  const timeoutMs = Number.isFinite(Number(f.timeoutMs)) && Number(f.timeoutMs) > 0 ? Number(f.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const given = Array.isArray(f.endpoints) && f.endpoints.length ? f.endpoints : DEFAULT_ENDPOINTS;
  const endpoints = given.map((e) => {
    const kind = String((e && e.kind) || '').trim();
    if (!LOCAL_KINDS.includes(kind)) {
      throw new Error(`model gateway: ${kind || 'an unnamed'} is not a local endpoint kind (this gateway has no cloud adapter)`);
    }
    const baseUrl = String((e && e.baseUrl) || '').trim();
    if (!baseUrl) throw new Error('model gateway: every endpoint needs a base URL');
    return { kind, baseUrl };
  });
  const adapters = endpoints.map((e) => ({ kind: e.kind, baseUrl: e.baseUrl, adapter: buildAdapter(e.kind, { transport, baseUrl: e.baseUrl, timeoutMs }) }));
  // A deadline sized for the call, not for the smallest call the gateway can make. An adapter carries its deadline, so a call
  // that asks for its own is served by adapters built for it; they are kept, so a loop of attempts over one clock builds one set.
  const byDeadline = new Map();
  function deadlineOf(asked) {
    const n = Number(asked);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : timeoutMs;
  }
  function adaptersFor(deadline) {
    if (deadline === timeoutMs) return adapters;
    if (!byDeadline.has(deadline)) {
      byDeadline.set(deadline, endpoints.map((e) => ({ kind: e.kind, baseUrl: e.baseUrl, adapter: buildAdapter(e.kind, { transport, baseUrl: e.baseUrl, timeoutMs: deadline }) })));
    }
    return byDeadline.get(deadline);
  }
  const aliases = Array.isArray(f.aliases) ? f.aliases.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim()) : [];
  const requiredCapabilities = Array.isArray(f.requiredCapabilities) ? f.requiredCapabilities : null;

  /** @param {any} attempts @param {number} deadline */
  function noModel(attempts, deadline) {
    // A daemon that never answered our own deadline is a wedged daemon, not a policy refusal - the caller did not cancel.
    if (attempts.some((a) => a.code === 'E_CANCELLED')) {
      return unavailable('E_STREAM_TIMEOUT',
        `the local daemon did not answer within ${deadline} ms; that is a slow or wedged daemon, not a refusal of the request`,
        { attempts, timeoutMs: deadline });
    }
    // The trail names the code AND says what it means, because a later copy layer reads this sentence: a capability gap
    // and a redirect must never read as "the daemon is not running" (slice 6 r1).
    const summary = attempts.length
      ? attempts.map((a) => `${a.kind}/${a.step}: ${a.code || a.state} - ${explainAttempt(a).text}`).join('; ')
      : 'no local endpoint was tried';
    return refused('E_NO_LOCAL_MODEL',
      `no local model answered (${summary}); there is no cloud fallback in this runtime`,
      { attempts });
  }

  /**
   * One inference, from selection to a contract result. The endpoint order is the order given, which is the whole of the
   * selection rule: no cloud, no consent flag, no fallback.
   * @param {{messages?: any, modelId?: string, signal?: any, timeoutMs?: number}} [call]
   */
  async function invoke(call) {
    const c = call || {};
    const deadline = deadlineOf(c.timeoutMs);
    const requestedModelId = typeof c.modelId === 'string' && c.modelId.trim() ? c.modelId.trim() : null;
    const attempts = [];
    const cancel = c.signal || null;
    if (c.signal && c.signal.aborted) {
      return refused('E_CANCELLED', 'the caller cancelled the request before it started', { attempts });
    }
    for (const entry of adaptersFor(deadline)) {
      const adapter = entry.adapter;
      const discovered = /** @type {any} */ (await adapter.discover(cancel));
      if (!discovered.ok) {
        if (discovered.code === 'E_CANCELLED' && c.signal && c.signal.aborted) {
          return refused('E_CANCELLED', 'the caller cancelled the request', { endpoint: discovered.url, attempts });
        }
        attempts.push({ kind: entry.kind, step: 'discover', state: discovered.state, code: discovered.code });
        continue;
      }
      const ids = discovered.models.map((m) => m.id);
      let modelId = requestedModelId;
      if (modelId) {
        if (!ids.includes(modelId)) {
          attempts.push({ kind: entry.kind, step: 'select', state: 'refused', code: 'E_MODEL_MISMATCH' });
          continue;
        }
      } else if (ids.length === 0) {
        attempts.push({ kind: entry.kind, step: 'select', state: 'unavailable', code: 'E_HEALTH_FAILED' });
        continue;
      } else {
        modelId = ids[0];
      }

      const capabilities = /** @type {any} */ (await adapter.capabilities(modelId, cancel));
      if (!capabilities.ok) {
        if (capabilities.state === 'unavailable') {
          attempts.push({ kind: entry.kind, step: 'capabilities', state: capabilities.state, code: capabilities.code });
          continue;
        }
        return Object.freeze({ ...capabilities, attempts });
      }
      if (requiredCapabilities) {
        const need = /** @type {any} */ (requireCapabilities(capabilities.capabilities, requiredCapabilities));
        if (need.ok !== true) return Object.freeze({ ...need, attempts });
      }

      const profile = resolveProfile({ modelId, capabilities: capabilities.capabilities, profileId: f.profileId || LOCAL_PROFILE_ID, aliases });
      const plan = /** @type {any} */ (planChatRequest({ profile, adapter: entry.kind, messages: c.messages }));
      if (plan.ok !== true) return Object.freeze({ ...plan, attempts });

      const reply = /** @type {any} */ (await adapter.chat(plan.body, cancel));
      if (!reply.ok) {
        // The adapter cannot tell its own timeout from a caller abort (N4). The gateway can: it knows whether the caller
        // aborted, so a wedged daemon is reported as an unavailable daemon and never as a refusal of the request.
        if (reply.code === 'E_CANCELLED') {
          if (c.signal && c.signal.aborted) {
            return refused('E_CANCELLED', 'the caller cancelled the request before the daemon answered', { endpoint: reply.endpoint, attempts });
          }
          return unavailable('E_STREAM_TIMEOUT',
            `the daemon did not answer within ${deadline} ms; that is a slow or wedged daemon, not a refusal of the request`,
            { endpoint: reply.endpoint, timeoutMs: deadline, attempts });
        }
        attempts.push({ kind: entry.kind, step: 'chat', state: reply.state, code: reply.code });
        continue;
      }

      const identity = /** @type {any} */ (checkModelIdentity({ requestedModelId: modelId, servedModelId: reply.model, aliases: profile.aliases }));
      if (identity.ok !== true) return Object.freeze({ ...identity, attempts });
      if (reply.content.trim() === '') {
        return unverified('E_EMPTY_ANSWER', 'the daemon answered with an empty message, which is not an answer', { endpoint: reply.endpoint, servedModelId: reply.model, attempts });
      }
      const truncation = /** @type {any} */ (checkTruncation({ estimate: plan.estimate, usage: reply.usage, contextWindow: profile.contextWindow.value }));
      if (truncation.ok !== true) return Object.freeze({ ...truncation, attempts });

      return served({
        endpoint: reply.endpoint,
        requestedModelId: modelId,
        servedModelId: reply.model,
        content: reply.content,
        usage: reply.usage,
      });
    }
    return noModel(attempts, deadline);
  }

  return Object.freeze({
    endpoints: Object.freeze(endpoints.map((e) => Object.freeze({ ...e }))),
    timeoutMs,
    invoke,
  });
}
