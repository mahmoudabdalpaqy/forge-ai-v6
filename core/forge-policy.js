// core/forge-policy.js
// Forge V6 P5 slice 4, revised in review round 1 (findings P5-1, P5-3, P5-4, P5-5) - capability probe, read/plan-only
// fail-closed, network egress policy, resource policy (ADR-P5-04; threat model T9/T10). Additive: wraps the helper
// client and window.fetch; no V5 file is edited. Everything is behind localStorage flag forge.policy.enforce (off by
// default), so V5 behaviour is unchanged until it is on - the same tripwire pattern as broker and trust (T1 stands).
//
// Fail closed to read/plan-only: with the flag on, every helper path the shared classifier (core/forge-helper-paths.js)
// calls 'run' or 'write' - INCLUDING call('/run'), the bypass found in review - requires a live paired helper
// (E_POLICY_NO_BOUNDARY before the network); an 'unknown' path refuses (E_POLICY_UNKNOWN_PATH); 'read' and the
// human's 'auth' channel stay open. The workspace bridge is NOT wrapped (P5-5): writeFile has a synchronous contract
// (brain-workflow reads res.ok synchronously); its boundary stays the V5 guard, proven behaviourally in slice 2.
// executionBoundary('bridge-write') remains as the check function.
//
// Egress policy (T9; P5-3/P5-4): strict URL parsing - http(s) only, no userinfo, exact hostname match, *.ts.net over
// https only (the helper client itself demands https there); key detection covers plain objects (case-insensitive),
// Headers instances and arrays of pairs; string, URL and Request-like ({url}) inputs.
//
// Resource policy (T10): helper-run timeout clamp (run() argument and call('/run') body alike), output cap (recorded,
// never silent), concurrency cap over the LIVE tracked running set plus in-flight admissions (fail closed, no queue),
// and the model gateway's existing per-provider pool set in one place.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge || !Forge.helper) throw new Error('Forge helper client must be loaded before core/forge-policy.js');

  var FLAG = 'forge.policy.enforce';
  // The egress policy: host -> may it receive keys? Built from the census baseline's recorded egress sites.
  var EGRESS = {
    '127.0.0.1': { keys: true, schemes: ['http', 'https'] }, // the Desktop Helper (loopback): the pairing token
    'localhost': { keys: true, schemes: ['http', 'https'] },
    'generativelanguage.googleapis.com': { keys: true, schemes: ['https'] }, // V5 cloud providers (P7 removes them)
    'api.groq.com': { keys: true, schemes: ['https'] },
    'openrouter.ai': { keys: true, schemes: ['https'] },
    'api.cerebras.ai': { keys: true, schemes: ['https'] },
    'api.mistral.ai': { keys: true, schemes: ['https'] },
    'pypi.org': { keys: false, schemes: ['https'] },        // registry metadata checks only
    'registry.npmjs.org': { keys: false, schemes: ['https'] },
    'cdn.jsdelivr.net': { keys: false, schemes: ['https'] }, // static assets
  };
  var TS_NET_SUFFIX = '.ts.net'; // the user's helper over Tailscale: keys allowed, HTTPS ONLY (the client demands it)
  var KEY_HEADERS = ['authorization', 'x-goog-api-key', 'api-key', 'x-api-key'];

  var RES = { runTimeoutMs: 120000, maxOutputBytes: 1048576, maxConcurrentRuns: 2, maxConcurrentModelCalls: 2 };
  // Admissions whose /run response has not landed in the helper-trust tracker yet. Once it lands, the tracker's set
  // carries the id, so a command is counted exactly once: liveRunCount() = tracked + preResponse.
  var preResponse = 0;

  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function enforcing() { try { var s = ls(); return !!(s && s.getItem(FLAG) === 'on'); } catch (e) { return false; } }
  function emit(name, data) { try { Forge.events && Forge.events.emit && Forge.events.emit(name, data); } catch (e) { /* best-effort */ } }
  function deny(code, reason) {
    /** @type {any} */ var err = new Error(reason);
    err.code = code;
    emit('policy:denied', { code: code, reason: reason });
    return err;
  }
  function classify(p) {
    return Forge.helperPaths && typeof Forge.helperPaths.classify === 'function'
      ? Forge.helperPaths.classify(String(p))
      : { kind: 'unknown', permission: null };
  }

  // ---- strict URL parsing (P5-3): no regex hostnames; userinfo, non-http(s) and weird ports refuse ---------------
  function parseHttpUrl(input) {
    var raw = typeof input === 'string' ? input : (input && typeof input.url === 'string' ? input.url : String(input || ''));
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([/?#]|$)/.exec(raw);
    if (!m) return null; // protocol-relative, relative, or unparseable
    var scheme = m[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return null;
    var authority = m[2];
    if (authority.indexOf('@') >= 0) return null; // userinfo: 127.0.0.1:1@evil.example is NOT loopback
    var hp = authority.split(':');
    if (hp.length > 2) return null; // IPv6 literals are not in the policy
    var host = hp[0].toLowerCase();
    if (!host || /[^a-z0-9.-]/.test(host)) return null;
    if (hp.length === 2 && !/^\d+$/.test(hp[1])) return null;
    return { scheme: scheme, host: host };
  }

  /** Pure egress decision, exported so the tests prove the decision apart from the wrapper. */
  function checkEgress(input, headers) {
    var u = parseHttpUrl(input);
    if (!u) return { ok: false, code: 'E_EGRESS_HOST', reason: 'not a plain http(s) URL (scheme, userinfo, host or port refused)' };
    var rule = EGRESS[u.host] || (u.host.slice(-TS_NET_SUFFIX.length) === TS_NET_SUFFIX ? { keys: true, schemes: ['https'] } : null);
    if (!rule) return { ok: false, code: 'E_EGRESS_HOST', reason: 'host ' + u.host + ' is not in the egress policy' };
    if (rule.schemes.indexOf(u.scheme) < 0) return { ok: false, code: 'E_EGRESS_HOST', reason: u.scheme + ' is not allowed to ' + u.host + ' (https only)' };
    var keyBearing = false;
    if (headers) {
      if (Array.isArray(headers)) { // arrays of [name, value] pairs first: arrays have forEach too
        headers.forEach(function (pair) { if (pair && KEY_HEADERS.indexOf(String(pair[0]).toLowerCase()) >= 0) keyBearing = true; });
      } else if (typeof headers.forEach === 'function') { // Headers (and Headers-like) instances
        headers.forEach(function (v, k) { if (KEY_HEADERS.indexOf(String(k).toLowerCase()) >= 0) keyBearing = true; });
      } else if (typeof headers === 'object') {
        for (var k in headers) { if (KEY_HEADERS.indexOf(String(k).toLowerCase()) >= 0) { keyBearing = true; break; } }
      }
    }
    if (keyBearing && !rule.keys) return { ok: false, code: 'E_EGRESS_KEYS', reason: 'host ' + u.host + ' must not receive keys' };
    return { ok: true, host: u.host, keys: keyBearing };
  }

  // window.fetch wrapper: refuse before the network when enforcing; pass through otherwise. Loads BEFORE app15.js
  // (index.html order), so app15's Gemini-key wrapper sits on top of this one and its key-bearing calls are checked.
  var realFetch = typeof root.fetch === 'function' ? root.fetch.bind(root) : null;
  if (realFetch) {
    root.fetch = function (url, opts) {
      if (enforcing()) {
        var d = checkEgress(url, opts && opts.headers);
        if (!d.ok) return Promise.reject(deny(d.code, d.reason));
      }
      return realFetch(url, opts);
    };
  }

  /**
   * The execution-boundary check. kind: 'run' | 'helper-write' | 'bridge-write' | 'read'.
   * Live, re-checked every call (ADR-P5-04: not a cached claim). Never throws.
   */
  async function executionBoundary(kind) {
    if (kind === 'read') return { ok: true };
    if (kind === 'bridge-write') {
      var guard = Forge.brain && Forge.brain.permissions;
      if (!guard || typeof guard.authorize !== 'function') return { ok: false, code: 'E_POLICY_NO_BOUNDARY', reason: 'no policy guard in this runtime, so a destructive bridge write has no boundary' };
      return { ok: true, boundary: 'permission-guard (advisory, in-page)' };
    }
    // run and helper writes need the only real boundary: a live paired helper.
    var paired = Forge.helperTrust && typeof Forge.helperTrust.paired === 'function' ? await Forge.helperTrust.paired() : false;
    if (!paired) return { ok: false, code: 'E_POLICY_NO_BOUNDARY', reason: 'no live paired helper: ' + kind + ' fails closed to read/plan-only (the helper is the only real boundary, verified on the user\'s device)' };
    return { ok: true, boundary: 'paired-helper (live check)' };
  }

  /** Live capability report: what this runtime can isolate right now. Not cached. */
  async function capabilityReport() {
    var sandbox = Forge.sandbox && typeof Forge.sandbox.probe === 'function'
      ? await Forge.sandbox.probe()
      : { adapter: null, available: false, isolates: { filesystem: false, network: false, process: false, resources: false }, notes: 'no sandbox registry' };
    var paired = Forge.helperTrust && typeof Forge.helperTrust.paired === 'function' ? await Forge.helperTrust.paired() : false;
    return {
      at: Date.now(),
      sandbox: sandbox,
      helperPaired: paired,
      brokerEnforcing: !!(Forge.broker && Forge.broker.enforcing && Forge.broker.enforcing()),
      policyEnforcing: enforcing(),
      resources: JSON.parse(JSON.stringify(RES)),
      modelConcurrency: Forge.models && typeof Forge.models.getCapacityStatus === 'function' ? Forge.models.getCapacityStatus() : null,
    };
  }

  function setResources(patch) {
    if (!patch || typeof patch !== 'object') return { ok: false, error: 'setResources takes an object' };
    for (var k of Object.keys(patch)) {
      if (!Object.prototype.hasOwnProperty.call(RES, k)) return { ok: false, error: 'unknown resource knob ' + k };
      var v = Number(patch[k]);
      if (!Number.isFinite(v) || v < 0) return { ok: false, error: k + ' must be a non-negative number' };
      RES[k] = Math.floor(v);
    }
    // Unify the model-call knob with the gateway's existing per-provider pool (the census's resource row).
    if (Object.prototype.hasOwnProperty.call(patch, 'maxConcurrentModelCalls') && Forge.models && typeof Forge.models.listAdapters === 'function' && typeof Forge.models.setProviderMaxConcurrent === 'function') {
      try { (Forge.models.listAdapters() || []).forEach(function (a) { Forge.models.setProviderMaxConcurrent(a.id || a, RES.maxConcurrentModelCalls); }); } catch (e) { /* the gateway keeps its own defaults */ }
    }
    return { ok: true, resources: JSON.parse(JSON.stringify(RES)) };
  }

  function liveRunCount() {
    var tracked = Forge.helperTrust && typeof Forge.helperTrust.runningIds === 'function' ? Forge.helperTrust.runningIds().length : 0;
    return tracked + preResponse;
  }
  function concurrencyProblem() {
    if (liveRunCount() >= RES.maxConcurrentRuns) {
      return deny('E_POLICY_CONCURRENCY', 'too many commands in flight (' + liveRunCount() + ' of at most ' + RES.maxConcurrentRuns + '); refuse, not queue');
    }
    return null;
  }
  function clampSeconds(t) {
    var maxS = RES.runTimeoutMs / 1000;
    return typeof t === 'number' ? Math.min(t, maxS) : maxS;
  }
  function capOutput(result) {
    if (result && typeof result.output === 'string' && result.output.length > RES.maxOutputBytes) {
      result.output = result.output.slice(0, RES.maxOutputBytes);
      result.outputTruncated = true;
      emit('policy:output-truncated', { bytes: RES.maxOutputBytes });
    }
    return result;
  }

  // ---- wraps (installed immediately, pass-through while the flag is off) ---------------------------------------
  // run(): an early gate (boundary + concurrency + clamp + output cap). The REAL admission is the /run call inside
  // it, which passes through the call() wrapper below - so a command is admitted and counted in exactly one place.
  var rawRun = Forge.helper.run;
  Forge.helper.run = function (program, args, cwd, timeout, meta) {
    if (!enforcing()) return rawRun.apply(Forge.helper, arguments);
    return (async function () {
      var b = await executionBoundary('run');
      if (!b.ok) throw deny(b.code, b.reason);
      var c = concurrencyProblem();
      if (c) throw c;
      return capOutput(await rawRun.call(Forge.helper, program, args, cwd, clampSeconds(timeout), meta));
    })();
  };

  var rawCall = Forge.helper.call;
  Forge.helper.call = function (p) {
    var outerArgs = arguments; // an inner async function would shadow these
    if (!enforcing()) return rawCall.apply(Forge.helper, outerArgs);
    var kind = classify(p).kind;
    if (kind === 'read' || kind === 'auth') return rawCall.apply(Forge.helper, outerArgs); // reads + the human's channel stay open
    if (kind === 'unknown') return Promise.reject(deny('E_POLICY_UNKNOWN_PATH', 'unknown helper path ' + String(p) + ': refused (fail closed)'));
    return (async function () {
      var b = await executionBoundary(kind === 'run' ? 'run' : 'helper-write');
      if (!b.ok) throw deny(b.code, b.reason);
      if (kind === 'run') {
        var c = concurrencyProblem();
        if (c) throw c;
        // Clamp the timeout in the /run body exactly like run()'s own argument (P5-1). preResponse covers the gap
        // until the response lands the id in the helper-trust tracker, so nothing is counted twice.
        var body = outerArgs.length > 1 && outerArgs[1] && typeof outerArgs[1] === 'object' ? outerArgs[1] : {};
        body = Object.assign({}, body, { timeout: clampSeconds(typeof body.timeout === 'number' ? body.timeout : undefined) });
        preResponse += 1;
        try {
          return await rawCall.call(Forge.helper, String(p), body);
        } finally { preResponse -= 1; }
      }
      return rawCall.apply(Forge.helper, outerArgs);
    })();
  };

  var api = Object.freeze({
    flag: FLAG,
    enforcing: enforcing,
    enable: function () { try { ls().setItem(FLAG, 'on'); return enforcing(); } catch (e) { return false; } },
    disable: function () { try { ls().setItem(FLAG, 'off'); return !enforcing(); } catch (e) { return false; } },
    capabilityReport: capabilityReport,
    executionBoundary: executionBoundary,
    checkEgress: checkEgress,
    egressHosts: function () { return Object.keys(EGRESS).concat(['*' + TS_NET_SUFFIX + ' (https only)']); },
    resources: function () { return JSON.parse(JSON.stringify(RES)); },
    setResources: setResources,
  });
  Forge.policy = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-policy', { layer: 'core', responsibility: 'Capability probe, read/plan-only fail-closed, egress policy and resource policy (ADR-P5-04)', exports: ['Forge.policy'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
