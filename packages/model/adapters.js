/* global AbortController, AbortSignal, setTimeout, clearTimeout */
// P7 slice 3 (ADR-P7-03): Ollama and LM Studio adapters - discovery, capabilities, health.
// Everything goes through the injected transport, so the loopback rule cannot be bypassed by choosing an adapter.
// Capabilities are a closed record with a provenance per field: 'declared' by the daemon, or 'unverified'. Nothing is
// assumed. Discovery is read-only: no adapter ever pulls, downloads or updates a model.

import { unavailable, refused, stateOfCode } from './contract.js';

const CAPABILITY_FIELDS = ['streaming', 'tools', 'contextWindow', 'maxOutput'];

/** @param {unknown} value @returns {number|null} */
function asNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {any} deps */
function requireTransport(deps) {
  if (!deps || !deps.transport || typeof deps.transport.request !== 'function') {
    throw new Error('model adapter: a transport is required (adapters never call fetch themselves)');
  }
  if (typeof deps.baseUrl !== 'string' || deps.baseUrl.trim() === '') throw new Error('model adapter: a base URL is required');
}

/** @param {{transport: {request: Function}, baseUrl: string, timeoutMs?: number}} deps */
function call(deps, path, init = {}, callerSignal = null) {
  const url = String(deps.baseUrl).replace(/\/+$/, '') + path;
  const timeoutMs = Number(deps.timeoutMs || 0);
  if (!timeoutMs) return deps.transport.request({ url, ...init, ...(callerSignal ? { signal: callerSignal } : {}) });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let signal = controller.signal;
  if (callerSignal) {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
      signal = AbortSignal.any([controller.signal, callerSignal]);
    } else if (typeof callerSignal.addEventListener === 'function') {
      if (callerSignal.aborted) controller.abort();
      else callerSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  return deps.transport.request({ url, ...init, signal }).finally(() => clearTimeout(timer));
}

/**
 * A transport failure keeps the state its code belongs to: a refusal (non-loopback, redirect, proxy, cancelled) stays a
 * refusal; a transport-level failure (unreachable, CORS) is unavailable. Neither is ever reported as served.
 * @param {any} res @param {string} what
 */
function transportFailure(res, what) {
  const code = res && res.code ? res.code : 'E_HEALTH_FAILED';
  const reason = `${what}: ${(res && res.reason) || 'the daemon did not answer'}`;
  const extra = { endpoint: res && res.url };
  return stateOfCode(code) === 'refused' ? refused(code, reason, extra) : unavailable(code, reason, extra);
}

/** @param {any} res @param {string} what */
function httpFailure(res, what) {
  if (res && res.status >= 200 && res.status < 300) return null;
  // A 404 on a per-model endpoint means the model is not installed, which is a different thing from an unhealthy daemon.
  // Only a per-model call can mean "that model is not installed". A 404 on discovery or health means this daemon does not
  // serve that endpoint at all - a different service holding the port, or an older build - which is unavailable, not a refusal.
  if (res && res.status === 404 && /^capabilities\(/.test(String(what))) return refused('E_MODEL_MISMATCH', `${what}: the daemon does not know that model (HTTP 404)`, { endpoint: res.url });
  return unavailable('E_HEALTH_FAILED', `${what}: the daemon answered HTTP ${res && res.status}`, { endpoint: res && res.url });
}

/** @param {any} res */
function parseJson(res) {
  try { return JSON.parse(res.text); } catch { return null; }
}

/** The capability record every adapter returns: value plus where it came from. */
function capabilitiesRecord(fields) {
  /** @type {Record<string, {value: unknown, source: string}>} */
  const out = {};
  for (const field of CAPABILITY_FIELDS) out[field] = fields[field] || { value: null, source: 'unverified' };
  return out;
}

/**
 * Ask for capabilities a caller needs. A field the daemon did not declare is a refusal, never a guess.
 * @param {Record<string, {value: unknown, source: string}>} record
 * @param {string[]} needed
 */
export function requireCapabilities(record, needed) {
  if (!Array.isArray(needed) || needed.length === 0) {
    return refused('E_CAPABILITY_REQUIRED', 'no required capabilities were given, so the check cannot pass', { missing: [] });
  }
  const missing = needed.filter((f) => !record[f] || record[f].source !== 'declared' || record[f].value === false || record[f].value === null);
  if (missing.length) return refused('E_CAPABILITY_REQUIRED', `the daemon did not declare: ${missing.join(', ')}`, { missing });
  return { ok: true };
}

/** A chat completion over the same transport. A plain object like every other adapter answer: never a contract result. */
function chatCall(deps) {
  return async function chat(body, signal) {
    const res = await call(deps, '/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, signal);
    if (!res.ok) return transportFailure(res, 'chat');
    const httpBad = httpFailure(res, 'chat');
    if (httpBad) return httpBad;
    const data = parseJson(res);
    if (!data || typeof data !== 'object') return unavailable('E_HEALTH_FAILED', 'chat: the daemon answered with something that is not a chat completion', { endpoint: res.url });
    const choice = Array.isArray(data.choices) ? data.choices[0] : null;
    const content = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : null;
    if (content === null) return unavailable('E_HEALTH_FAILED', 'chat: the daemon answered without a message', { endpoint: res.url });
    return { ok: true, endpoint: res.url, model: typeof data.model === 'string' ? data.model : null, content, usage: data.usage || null };
  };
}

/** @param {{transport: {request: Function}, baseUrl: string, timeoutMs?: number}} deps */
export function createOllamaAdapter(deps) {
  requireTransport(deps);
  return {
    id: 'ollama',
    async discover(signal) {
      const res = await call(deps, '/api/tags', {}, signal);
      if (!res.ok) return transportFailure(res, 'discovery');
      const httpBad = httpFailure(res, 'discovery');
      if (httpBad) return httpBad;
      const body = parseJson(res);
      const list = body && Array.isArray(body.models) ? body.models : null;
      if (!list) return unavailable('E_HEALTH_FAILED', 'discovery: the daemon answered without a model list', { endpoint: res.url });
      // Anything can listen on a port: a null entry or one with no usable id is dropped, never surfaced as a model.
      const models = list.filter((m) => m && typeof m === 'object')
        .map((m) => ({ id: String(m.name || m.model || '').trim(), digest: m.digest || null, size: asNumber(m.size), details: m.details || null }))
        .filter((m) => m.id !== '');
      return { ok: true, endpoint: res.url, models };
    },
    /** @param {string} model */
    async capabilities(model, signal) {
      const res = await call(deps, '/api/show', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model }) }, signal);
      if (!res.ok) return transportFailure(res, `capabilities(${model})`);
      const httpBad = httpFailure(res, `capabilities(${model})`);
      if (httpBad) return httpBad;
      const body = parseJson(res) || {};
      const declared = Array.isArray(body.capabilities) ? body.capabilities : null;
      const info = body.model_info && typeof body.model_info === 'object' ? body.model_info : {};
      const contextKey = Object.keys(info).find((k) => /context_length$/i.test(k));
      const contextWindow = contextKey ? asNumber(info[contextKey]) : null;
      return {
        ok: true, endpoint: res.url, model,
        capabilities: capabilitiesRecord({
          streaming: declared ? { value: declared.includes('completion') || declared.includes('chat'), source: 'declared' } : undefined,
          tools: declared ? { value: declared.includes('tools'), source: 'declared' } : undefined,
          contextWindow: contextWindow ? { value: contextWindow, source: 'declared' } : undefined,
          maxOutput: undefined,
        }),
      };
    },
    chat: chatCall(deps),
    async health(signal) {
      const started = Date.now();
      const res = await call(deps, '/v1/models', {}, signal);
      if (!res.ok) return transportFailure(res, 'health');
      const httpBad = httpFailure(res, 'health');
      if (httpBad) return httpBad;
      const versionRes = await call(deps, '/api/version', {}, signal);
      const versionBody = versionRes.ok ? parseJson(versionRes) : null;
      return { ok: true, endpoint: res.url, latencyMs: Date.now() - started, version: versionBody && versionBody.version ? String(versionBody.version) : null };
    },
  };
}

/** @param {{transport: {request: Function}, baseUrl: string, timeoutMs?: number}} deps */
export function createLmStudioAdapter(deps) {
  requireTransport(deps);
  return {
    id: 'lmstudio',
    async discover(signal) {
      const res = await call(deps, '/v1/models', {}, signal);
      if (!res.ok) return transportFailure(res, 'discovery');
      const httpBad = httpFailure(res, 'discovery');
      if (httpBad) return httpBad;
      const body = parseJson(res);
      const list = body && Array.isArray(body.data) ? body.data : null;
      if (!list) return unavailable('E_HEALTH_FAILED', 'discovery: the daemon answered without a model list', { endpoint: res.url });
      const models = list.filter((m) => m && typeof m === 'object')
        .map((m) => ({
          id: String(m.id || '').trim(),
          digest: m.digest || null,
          size: asNumber(m.size),
          contextWindow: asNumber(m.max_context_length) || asNumber(m.loaded_context_length) || null,
        }))
        .filter((m) => m.id !== '');
      return { ok: true, endpoint: res.url, models };
    },
    /** @param {string} model */
    async capabilities(model, signal) {
      const res = await call(deps, '/v1/models', {}, signal);
      if (!res.ok) return transportFailure(res, `capabilities(${model})`);
      const httpBad = httpFailure(res, `capabilities(${model})`);
      if (httpBad) return httpBad;
      const body = parseJson(res) || {};
      const entry = (Array.isArray(body.data) ? body.data : []).find((m) => String(m.id) === String(model));
      if (!entry) return refused('E_MODEL_MISMATCH', `the daemon does not list ${model}`, { model });
      const contextWindow = asNumber(entry.max_context_length) || asNumber(entry.loaded_context_length) || null;
      return {
        ok: true, endpoint: res.url, model,
        capabilities: capabilitiesRecord({
          // LM Studio's own capability vocabulary is Ollama's ('completion'/'chat'): an array in some future LM Studio vocabulary reads
          // as a declared absence, which fails closed rather than assuming streaming. Revisit only if LM Studio documents its own list.
          streaming: entry.capabilities && Array.isArray(entry.capabilities) ? { value: entry.capabilities.includes('completion') || entry.capabilities.includes('chat'), source: 'declared' } : undefined,
          tools: entry.capabilities && Array.isArray(entry.capabilities) ? { value: entry.capabilities.includes('tools'), source: 'declared' } : undefined,
          contextWindow: contextWindow ? { value: contextWindow, source: 'declared' } : undefined,
          maxOutput: undefined,
        }),
      };
    },
    chat: chatCall(deps),
    async health(signal) {
      const started = Date.now();
      const res = await call(deps, '/v1/models', {}, signal);
      if (!res.ok) return transportFailure(res, 'health');
      const httpBad = httpFailure(res, 'health');
      if (httpBad) return httpBad;
      return { ok: true, endpoint: res.url, latencyMs: Date.now() - started, version: null };
    },
  };
}
