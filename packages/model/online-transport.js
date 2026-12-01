// P7 slice 9b (ADR-P7-09): the online transport, and the fixed host set it may reach.
// What this proves: the online path can reach exactly one provider host, hard-coded, and nothing else - not a host the
// configuration names, not a redirect target, not a plain-http URL. The configured base URL must MATCH the set, which is
// the same shape the local path uses for literal loopback: the rule is in code, and the configuration is checked against it.
// What this does NOT prove: that the provider is trustworthy or honest, or that the page can see a proxy (it cannot).

/* global URL */

/** The only hosts the online path may reach. Adding one is a code change with a test and the user's approval. */
export const ONLINE_PROVIDER_HOSTS = Object.freeze(['generativelanguage.googleapis.com']);

/**
 * The pure rule. https only, no userinfo, no explicit port other than 443, and the host must be one of the fixed set.
 * @param {unknown} raw
 * @param {readonly string[]} [hosts]
 * @returns {{ok: true, url: string, host: string} | {ok: false, code: string, reason: string}}
 */
export function classifyOnlineUrl(raw, hosts = ONLINE_PROVIDER_HOSTS) {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, code: 'E_BAD_URL', reason: 'an online URL string is required' };
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: 'E_BAD_URL', reason: 'not a plain https URL' };
  }
  if (url.username || url.password) return { ok: false, code: 'E_BAD_URL', reason: 'userinfo is not allowed in an online endpoint' };
  if (url.protocol !== 'https:') return { ok: false, code: 'E_BAD_URL', reason: `scheme ${url.protocol} is not https; the online path is https only` };
  if (url.port !== '' && url.port !== '443') return { ok: false, code: 'E_BAD_URL', reason: `port ${url.port} is not the https port` };
  const host = url.hostname.toLowerCase();
  if (!hosts.includes(host)) {
    return {
      ok: false,
      code: 'E_ONLINE_HOST_REFUSED',
      reason: `host ${host || '(none)'} is not in the fixed online provider set (${hosts.join(', ')}); the configuration cannot widen it`,
    };
  }
  return { ok: true, url: url.toString(), host };
}

/**
 * @param {{fetchImpl?: Function, hosts?: readonly string[]}} deps
 */
export function createOnlineTransport(deps) {
  const d = /** @type {any} */ (deps || {});
  const fetchImpl = d.fetchImpl;
  if (typeof fetchImpl !== 'function') throw new Error('online transport: a fetch implementation is required (the runtime never calls global fetch)');
  const hosts = Array.isArray(d.hosts) && d.hosts.length ? Object.freeze([...d.hosts]) : ONLINE_PROVIDER_HOSTS;
  return {
    profile: 'online',
    hosts,
    /**
     * One request, checked against the fixed host set before anything leaves. The caller passes
     * `{url, method, headers, body, signal}`; nothing here trusts a value it was handed.
     * @param {any} req
     */
    async request(req) {
      const r = req || {};
      const verdict = /** @type {any} */ (classifyOnlineUrl(r.url, hosts));
      if (!verdict.ok) return { ok: false, code: verdict.code, reason: verdict.reason, url: String(r.url || '') };
      let res;
      try {
        res = await fetchImpl(verdict.url, {
          method: r.method || 'GET',
          headers: r.headers || {},
          body: r.body,
          signal: r.signal,
          redirect: 'manual',
          credentials: 'omit',
        });
      } catch (err) {
        const e = /** @type {any} */ (err || {});
        const aborted = e && (e.name === 'AbortError' || e.code === 'ABORT_ERR');
        return {
          ok: false,
          code: aborted ? 'E_CANCELLED' : 'E_ONLINE_UNAVAILABLE',
          reason: aborted ? 'the request was cancelled' : `the online provider could not be reached (${String((e && e.message) || 'no detail')})`,
          url: verdict.url,
        };
      }
      const status = Number(res && res.status) || 0;
      if (status >= 300 && status < 400) {
        return { ok: false, code: 'E_REDIRECT', reason: `the online provider answered with a ${status}; this transport refuses to follow it`, url: verdict.url };
      }
      let text = '';
      try {
        text = typeof res.text === 'function' ? await res.text() : '';
      } catch {
        text = '';
      }
      return { ok: status >= 200 && status < 300, status, body: text, url: verdict.url };
    },
  };
}

/** A transport that refuses every online attempt and records it: the online deny-all used by the tests. */
export function createOnlineDenyAll() {
  const attempts = [];
  return {
    profile: 'online-deny-all',
    get attempts() { return attempts.slice(); },
    async request(req) {
      const url = String((req && req.url) || '');
      attempts.push({ url, code: 'E_EGRESS_DENIED' });
      return { ok: false, code: 'E_EGRESS_DENIED', reason: 'the online deny-all transport refuses every request', url };
    },
  };
}
