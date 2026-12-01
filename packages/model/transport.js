/* global URL */
// P7 slice 2 (ADR-P7-02): one injected transport, two enforcement profiles.
// The runtime never calls global fetch itself. A profile decides what can be enforced in its environment:
//  - browser: a literal loopback address only (hostnames refused, `localhost` included, so there is nothing to resolve and
//    DNS rebinding is disposed of by construction), scheme/port/userinfo rules, redirect:'error'.
//  - node-harness: the same rules plus proxy-variable refusal, and it refuses to construct without an env object because
//    it cannot check what it cannot see.
// What this does NOT prove in a page: that a proxy is absent (a page cannot see one), or that an attempt never left the
// process. Those are harness-only facts, and the close wording says so.

const LOOPBACK_V4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];

/** @param {string} host @returns {boolean} */
export function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === '::1') return true;
  const m = LOOPBACK_V4.exec(h);
  return Boolean(m) && [m[1], m[2], m[3]].every((o) => Number(o) <= 255);
}

/**
 * The one rule, pure and testable without a socket.
 * @param {unknown} raw
 * @param {{tls?: boolean}} [opts]
 * @returns {{ok: true, url: string, host: string, port: string, tls: boolean} | {ok: false, code: string, reason: string}}
 */
export function classifyBaseUrl(raw, opts = {}) {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, code: 'E_BAD_URL', reason: 'a base URL string is required' };
  /** @type {URL} */
  let url;
  try { url = new URL(raw); } catch { return { ok: false, code: 'E_BAD_URL', reason: 'not a plain http(s) URL' }; }
  if (url.username || url.password) return { ok: false, code: 'E_BAD_URL', reason: 'userinfo is not allowed in a model endpoint' };
  const tls = url.protocol === 'https:';
  if (url.protocol !== 'http:' && !tls) return { ok: false, code: 'E_BAD_URL', reason: `scheme ${url.protocol} is not http or https` };
  // Host before the TLS declaration: a non-loopback host is E_NON_LOOPBACK whatever its scheme, so the refusal names the
  // real problem instead of a scheme technicality.
  const host = url.hostname.toLowerCase();
  if (!isLoopbackHost(host)) {
    return { ok: false, code: 'E_NON_LOOPBACK', reason: `host ${host || '(none)'} is not a literal loopback address; hostnames (localhost included) are refused` };
  }
  if (tls && opts.tls !== true) return { ok: false, code: 'E_BAD_URL', reason: 'https needs the endpoint declared as TLS (a local daemon is http unless it says otherwise)' };
  if (url.port === '') return { ok: false, code: 'E_BAD_URL', reason: 'an explicit, non-default port is required' };
  return { ok: true, url: url.toString(), host: host.replace(/^\[|\]$/g, ''), port: url.port, tls };
}

/** @param {unknown} err @returns {boolean} */
function isRedirectError(err) {
  const e = /** @type {any} */ (err || {});
  const text = `${e.message || ''} ${e.cause && (e.cause.message || e.cause.code) || ''}`.toLowerCase();
  return text.includes('redirect');
}

/**
 * @param {{fetchImpl?: Function, tls?: boolean}} deps
 * @param {string} profileName
 */
function baseRequest(deps, profileName) {
  const fetchImpl = deps && deps.fetchImpl;
  if (typeof fetchImpl !== 'function') throw new Error('model transport: a fetch implementation is required (the runtime never calls global fetch)');
  return async function request(req) {
    const r = req || {};
    const check = classifyBaseUrl(r.url, { tls: deps.tls === true });
    if (!check.ok) {
      const bad = /** @type {any} */ (check);
      return { ok: false, code: bad.code, reason: bad.reason, url: String(r.url || '') };
    }
    const options = {
      method: r.method || 'GET',
      headers: r.headers || {},
      // 'manual' rather than 'error': the runtime then sees the 3xx (or an opaque redirect in a page) and refuses it
      // itself, instead of depending on how a fetch implementation words its redirect error.
      redirect: 'manual',
      credentials: 'omit',
      ...(r.body === undefined ? {} : { body: r.body }),
      ...(r.signal === undefined ? {} : { signal: r.signal }),
    };
    try {
      const res = await fetchImpl(check.url, options);
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        return { ok: false, code: 'E_REDIRECT', reason: 'a redirect was refused (the runtime never follows one)', url: check.url };
      }
      const text = await res.text();
      return { ok: true, status: res.status, url: check.url, host: check.host, text, options };
    } catch (e) {
      const err = /** @type {any} */ (e || {});
      if (err.name === 'AbortError') return { ok: false, code: 'E_CANCELLED', reason: 'the request was cancelled', url: check.url };
      if (isRedirectError(e)) return { ok: false, code: 'E_REDIRECT', reason: 'a redirect was refused', url: check.url };
      if (profileName === 'browser') {
        // A page cannot tell a CORS refusal from a daemon that is not running: both surface as an opaque fetch failure.
        // The code names CORS because that is the fixable case, and the reason names both.
        return { ok: false, code: 'E_CORS', reason: 'the page could not read the endpoint: a CORS refusal (allow this app origin in the daemon settings) or a daemon that is not running', url: check.url };
      }
      const msg = err.message || 'fetch failed';
      return { ok: false, code: 'E_DAEMON_UNREACHABLE', reason: `the endpoint did not answer: ${msg}`, url: check.url };
    }
  };
}

/** @param {{fetchImpl: Function, tls?: boolean}} deps */
export function createBrowserTransport(deps) {
  const request = baseRequest(deps, 'browser');
  return { profile: 'browser', request };
}

/**
 * @param {{fetchImpl: Function, env: Record<string, string|undefined>, tls?: boolean}} deps
 */
export function createNodeHarnessTransport(deps) {
  const env = deps && deps.env;
  if (!env || typeof env !== 'object') throw new Error('model transport: the node-harness profile needs an env object to check proxy variables');
  const request = baseRequest(deps, 'node-harness');
  return {
    profile: 'node-harness',
    async request(req) {
      const set = PROXY_KEYS.filter((k) => typeof env[k] === 'string' && env[k].trim() !== '');
      if (set.length) return { ok: false, code: 'E_PROXY', reason: `a proxy variable is set (${set[0]}); this profile refuses to run through a proxy`, url: String((req && req.url) || '') };
      return request(req);
    },
  };
}

/** @param {{request: Function, profile?: string}} inner */
export function createCaptureTransport(inner) {
  if (!inner || typeof inner.request !== 'function') throw new Error('model transport: a capture transport needs an inner transport');
  /** @type {{url: string, host: string, decision: string, code: string|null}[]} */
  const attempts = [];
  return {
    profile: `capture:${inner.profile || 'unknown'}`,
    get attempts() { return attempts.slice(); },
    /** Attempts whose URL host was not a literal loopback address: the harness asserts this is empty.
     * A URL that does not parse counts as non-loopback here: conservative on purpose, so slice 6's zero-egress
     * assertion can never read a malformed attempt as a loopback one. */
    nonLoopback() { return attempts.filter((a) => !isLoopbackHost(a.host)); },
    async request(req) {
      const raw = String((req && req.url) || '');
      let host = '';
      try { host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { host = ''; }
      const res = await inner.request(req);
      attempts.push({ url: raw, host, decision: res && res.ok ? 'allowed' : 'refused', code: (res && res.code) || null });
      return res;
    },
  };
}

/** A transport that refuses everything and records every attempt: the deny-all run. */
export function createDenyAllTransport() {
  /** @type {{url: string, host: string, decision: string, code: string|null}[]} */
  const attempts = [];
  return {
    profile: 'deny-all',
    get attempts() { return attempts.slice(); },
    async request(req) {
      const raw = String((req && req.url) || '');
      let host = '';
      try { host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { host = ''; }
      attempts.push({ url: raw, host, decision: 'refused', code: 'E_EGRESS_DENIED' });
      return { ok: false, code: 'E_EGRESS_DENIED', reason: 'the deny-all transport refuses every request', url: raw };
    },
  };
}
