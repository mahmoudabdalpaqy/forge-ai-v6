// P7 slice 9b (ADR-P7-09): the Gemini adapter for the online fallback - the free path the user already uses in V5.
// What this proves: the request is built here, the key travels in a header and nowhere else, a non-2xx answer is never read
// as an answer, an exhausted free quota is a named refusal rather than a silent failure, and every result is a contract
// result. What this does NOT prove: that the provider is reachable from his network, that the model is any good, or that the
// free tier's terms stay as they are. The transport underneath owns the host allowlist; this adapter never widens it.

import { served, refused, unavailable, unverified } from './contract.js';
import { resolveProfile, estimateTokens, DEFAULT_PROFILE_ID } from './profiles.js';

// A live name, checked on 2026-12-10: gemini-2.0-flash and gemini-2.5-flash answer HTTP 404 "no longer available to new
// users" for a fresh key, which is why a dead name is reported as dead rather than as a connection problem below.
// docs/MODEL_AVAILABILITY.md records the probe; scripts/agent/cloud.mjs carries the ordered fallback list for rows.
export const DEFAULT_ONLINE_MODEL = 'gemini-3.5-flash';
export const DEFAULT_ONLINE_BASE = 'https://generativelanguage.googleapis.com';
/** The online path starts from the same conservative profile the local path uses; a wider window needs evidence. */
export const ONLINE_PROFILE_ID = DEFAULT_PROFILE_ID;

/**
 * The online profile: the budget the request is planned against, before anything leaves the machine. Nothing here trusts
 * the provider's marketing numbers: the window comes from the profile table unless a caller injects measured or declared
 * values, exactly as on the local side.
 * @param {{model?: string, capabilities?: any, measured?: any, profileId?: string}} [input]
 */
export function resolveOnlineProfile(input) {
  const i = input || {};
  return resolveProfile({
    modelId: i.model || DEFAULT_ONLINE_MODEL,
    capabilities: i.capabilities,
    measured: i.measured,
    profileId: i.profileId || ONLINE_PROFILE_ID,
  });
}

/**
 * Plan the online request, or refuse it as E_CONTEXT_BUDGET before a body exists. System messages become the provider's
 * system instruction and are never turned into a user turn; `contents` carries the conversation only.
 * @param {{profile: any, messages?: any[], maxOutputTokens?: number}} input
 */
export function planOnlineRequest(input) {
  const i = /** @type {any} */ (input || {});
  const profile = i.profile;
  if (!profile || !profile.modelId || !profile.contextWindow || !profile.maxOutput
    || typeof profile.contextWindow.value !== 'number' || typeof profile.maxOutput.value !== 'number') {
    throw new Error('online plan: a resolved profile is required (contextWindow and maxOutput must carry a numeric value)');
  }
  const messages = Array.isArray(i.messages) ? i.messages : [];
  const systemTexts = [];
  const contents = [];
  for (const m of messages) {
    const message = /** @type {any} */ (m || {});
    const role = typeof message.role === 'string' ? message.role : 'user';
    const text = String(message.content === undefined || message.content === null ? '' : message.content);
    if (role === 'system') {
      systemTexts.push(text);
      continue;
    }
    contents.push({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text }] });
  }
  const estimate = estimateTokens(messages);
  const contextValue = profile.contextWindow.value;
  const outputValue = profile.maxOutput.value;
  const budget = contextValue - outputValue;
  if (estimate > budget) {
    return refused('E_CONTEXT_BUDGET',
      `the conversation is an estimated ${estimate} tokens, over the ${budget} the online profile allows (${contextValue} context minus ${outputValue} output, profile ${profile.profileId}); the runtime refuses before sending rather than truncate`,
      { estimate, budget, contextWindow: contextValue, maxOutput: outputValue, profileId: profile.profileId, estimateLabel: 'estimate' });
  }
  const asked = Number(i.maxOutputTokens);
  const cap = Number.isFinite(asked) && asked > 0 ? Math.min(asked, outputValue) : outputValue;
  const body = { contents, generationConfig: { maxOutputTokens: cap } };
  if (systemTexts.length) body.systemInstruction = { parts: [{ text: systemTexts.join('\n\n') }] };
  return Object.freeze({ ok: true, estimate, budget, profileId: profile.profileId, estimateLabel: 'estimate', body: Object.freeze(body) });
}

/**
 * @param {{transport: {request: Function}, baseUrl?: string, model?: string, apiKey?: string, maxOutputTokens?: number}} deps
 */
export function createGeminiAdapter(deps) {
  const d = /** @type {any} */ (deps || {});
  if (!d.transport || typeof d.transport.request !== 'function') throw new Error('gemini adapter: a transport is required');
  const baseUrl = String(d.baseUrl || DEFAULT_ONLINE_BASE).replace(/\/+$/, '');
  const model = String(d.model || DEFAULT_ONLINE_MODEL).trim();
  // Resolved once: the profile is a property of the model, and the budget must not depend on the call.
  const profile = resolveOnlineProfile({ model, capabilities: d.capabilities, measured: d.measured, profileId: d.profileId });
  const apiKey = typeof d.apiKey === 'string' ? d.apiKey.trim() : '';
  const maxOutputTokens = Number.isFinite(Number(d.maxOutputTokens)) && Number(d.maxOutputTokens) > 0 ? Number(d.maxOutputTokens) : 1024;

  return {
    id: 'gemini',
    provider: 'gemini',
    model,
    /** @param {{messages?: any[], signal?: any}} [invokeInput] */
    async invoke(invokeInput) {
      const c = /** @type {any} */ (invokeInput || {});
      if (!apiKey) {
        // No key is a refusal that says so, never a silent no-op and never a request without a key.
        return refused('E_CLOUD_DISABLED', 'online fallback is on but no key is configured for the online provider, so nothing was sent; paste a free key in Settings and try again', { provider: 'gemini' });
      }
      const messages = Array.isArray(c.messages) ? c.messages : [];
      // Planned against the online profile first: an over-window conversation is refused here, so no body and no request
      // ever exist for it.
      const plan = /** @type {any} */ (planOnlineRequest({ profile, messages, maxOutputTokens }));
      if (!plan.ok) return plan;
      const body = JSON.stringify(plan.body);
      const res = await d.transport.request({
        url: `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body,
        signal: c.signal,
      });
      const r = /** @type {any} */ (res || {});
      if (!r.ok) {
        // The transport's own refusals keep their codes (a host outside the fixed set, a redirect, a cancel).
        if (['E_ONLINE_HOST_REFUSED', 'E_REDIRECT', 'E_CANCELLED', 'E_BAD_URL', 'E_EGRESS_DENIED'].includes(r.code)) {
          return refused(r.code, r.reason || 'the online request was refused', { provider: 'gemini' });
        }
        const status = Number(r.status) || 0;
        // A retired model name is not a network problem, and retrying will not fix it: carry the provider's own
        // sentence so the notice says the name is dead and the person can pick another model in Settings.
        let providerSaid = '';
        try {
          const parsedBody = r.body ? JSON.parse(String(r.body)) : null;
          providerSaid = String((parsedBody && parsedBody.error && parsedBody.error.message) || '');
        } catch { providerSaid = ''; }
        if (status === 404 || /no longer available to new users/i.test(providerSaid)) {
          return unavailable('E_ONLINE_UNAVAILABLE', `this model name is dead for this key (HTTP ${status || 'no status'}${providerSaid ? ': ' + providerSaid : ''}) - pick another model in Settings`, { provider: 'gemini', status, model });
        }
        // A 5xx is the provider being busy, not the request being wrong: say it is temporary and that trying again is
        // the fix, so a bare "did not answer usefully (503)" does not leave the person guessing.
        if (status >= 500) {
          return unavailable('E_ONLINE_UNAVAILABLE', `the provider is having a temporary problem (HTTP ${status}${providerSaid ? ': ' + providerSaid : ''}); nothing was retried and nothing was upgraded - this is on their side, so trying again in a minute is the fix`, { provider: 'gemini', status, model });
        }
        if (status === 429) {
          return unavailable('E_ONLINE_UNAVAILABLE', 'the online provider\'s free quota is exhausted; nothing was retried and nothing was upgraded. Wait for the free limit to reset, switch to another provider, or use a local model', { provider: 'gemini', status });
        }
        return unavailable('E_ONLINE_UNAVAILABLE', `the online provider did not answer usefully (${status || 'no status'}); check the connection and try again, or switch to another provider`, { provider: 'gemini', status });
      }
      /** @type {any} */
      let parsed = null;
      try {
        parsed = r.body ? JSON.parse(r.body) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object') {
        return unavailable('E_ONLINE_UNAVAILABLE', 'the online provider answered with something that is not JSON; try again, or switch to another provider', { provider: 'gemini' });
      }
      const candidate = Array.isArray(parsed.candidates) ? parsed.candidates[0] : null;
      const parts = candidate && candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
      const content = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('');
      if (content.trim() === '') {
        return unverified('E_EMPTY_ANSWER', 'the online model answered with an empty message, which is not an answer', { provider: 'gemini' });
      }
      // The served model id comes from the provider's own answer. When it names none, the result says so instead of
      // repeating the requested id: `via.model` must never claim a model that the provider did not name (review 3 note).
      if (typeof parsed.modelVersion !== 'string' || parsed.modelVersion.trim() === '') {
        return unverified('E_NO_MODEL_ID', 'the online provider answered without naming a model, so the runtime cannot tell which model answered', { provider: 'gemini' });
      }
      const servedModelId = parsed.modelVersion.trim();
      const usage = parsed.usageMetadata && typeof parsed.usageMetadata === 'object'
        ? { prompt_tokens: Number(parsed.usageMetadata.promptTokenCount) || 0, completion_tokens: Number(parsed.usageMetadata.candidatesTokenCount) || 0 }
        : null;
      return served({
        endpoint: r.url || baseUrl,
        requestedModelId: model,
        servedModelId,
        content,
        usage,
      });
    },
  };
}
