// P7 slice 9b (ADR-P7-09): the Gemini adapter for the online fallback - the free path the user already uses in V5.
// What this proves: the request is built here, the key travels in a header and nowhere else, a non-2xx answer is never read
// as an answer, an exhausted free quota is a named refusal rather than a silent failure, and every result is a contract
// result. What this does NOT prove: that the provider is reachable from his network, that the model is any good, or that the
// free tier's terms stay as they are. The transport underneath owns the host allowlist; this adapter never widens it.

import { served, refused, unavailable, unverified } from './contract.js';

export const DEFAULT_ONLINE_MODEL = 'gemini-2.0-flash';
export const DEFAULT_ONLINE_BASE = 'https://generativelanguage.googleapis.com';

/**
 * @param {{transport: {request: Function}, baseUrl?: string, model?: string, apiKey?: string, maxOutputTokens?: number}} deps
 */
export function createGeminiAdapter(deps) {
  const d = /** @type {any} */ (deps || {});
  if (!d.transport || typeof d.transport.request !== 'function') throw new Error('gemini adapter: a transport is required');
  const baseUrl = String(d.baseUrl || DEFAULT_ONLINE_BASE).replace(/\/+$/, '');
  const model = String(d.model || DEFAULT_ONLINE_MODEL).trim();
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
        return refused('E_CLOUD_DISABLED', 'online fallback is on but no key is configured for the online provider, so nothing was sent', { provider: 'gemini' });
      }
      const messages = Array.isArray(c.messages) ? c.messages : [];
      const contents = messages.map((m) => ({
        role: m && m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String((m && m.content) || '') }],
      }));
      const body = JSON.stringify({ contents, generationConfig: { maxOutputTokens } });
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
        if (status === 429) {
          return unavailable('E_ONLINE_UNAVAILABLE', 'the online provider\'s free quota is exhausted; nothing was retried and nothing was upgraded', { provider: 'gemini', status });
        }
        return unavailable('E_ONLINE_UNAVAILABLE', `the online provider did not answer usefully (${status || 'no status'})`, { provider: 'gemini', status });
      }
      /** @type {any} */
      let parsed = null;
      try {
        parsed = r.body ? JSON.parse(r.body) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object') {
        return unavailable('E_ONLINE_UNAVAILABLE', 'the online provider answered with something that is not JSON', { provider: 'gemini' });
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
