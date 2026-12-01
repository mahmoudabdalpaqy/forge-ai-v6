// core/forge-policy.js
// Forge V6 P5 slice 4 - capability probe, read/plan-only fail-closed, network egress policy, resource policy
// (ADR-P5-04; threat model T9/T10). Additive: wraps the helper client, the workspace bridge and window.fetch;
// no V5 file is edited. Everything is behind localStorage flag forge.policy.enforce (off by default), so V5
// behaviour is unchanged until it is on - the same tripwire pattern as the broker and helper trust (T1 stands).
//
// Capability probe (ADR-P5-04): Forge.policy.capabilityReport() is LIVE state, re-checked on every call: the sandbox
// adapter probe (the stub isolates nothing) and a live helper pairing check (paired() = live health/info, never
// !!token). The word "isolation" is NOT claimed for this phase.
//
// Fail closed to read/plan-only: when the flag is on, risk:'run' (helper.run) and helper write paths require a live
// paired helper (the only real boundary, ASSUMED here, verified on the user's device); a missing boundary refuses
// with E_POLICY_NO_BOUNDARY while read and plan paths stay open. The check sits in this async wrapper rather than the
// broker's synchronous decide path - recorded as a deliberate placement deviation in ADR-P5-04's status.
//
// Egress policy (T9): which hosts the page may talk to, and which of them may receive KEYS (API keys, the helper
// token). Unknown hosts are refused; key-bearing requests to a no-keys host are refused. The known hosts are the ones
// the census recorded (tests/architecture/execution-surface-baseline.txt). This bounds where keys can go; it does not
// remove cloud providers from the execution path (that is P7).
//
// Resource policy (T10): one place for the knobs the census found per call site: helper-run timeout clamp, helper-run
// output cap (truncation is recorded, never silent), helper-run concurrency (fail closed, no queue), and the model
// gateway's existing per-provider concurrency pool set in one place.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge || !Forge.helper) throw new Error('Forge helper client must be loaded before core/forge-policy.js');

  var FLAG = 'forge.policy.enforce';
  var HELPER_WRITE_PATHS = ['/fs/write', '/fs/undo'];
  // The egress policy: host -> may it receive keys? Built from the census baseline's recorded egress sites.
  var EGRESS = {
    '127.0.0.1': { keys: true },   // the Desktop Helper (loopback): the pairing token travels here
    'localhost': { keys: true },
    'generativelanguage.googleapis.com': { keys: true },  // V5 cloud model providers receive API keys (P7 removes them)
    'api.groq.com': { keys: true },
    'openrouter.ai': { keys: true },
    'api.cerebras.ai': { keys: true },
    'api.mistral.ai': { keys: true },
    'pypi.org': { keys: false },          // registry metadata checks only
    'registry.npmjs.org': { keys: false },
    'cdn.jsdelivr.net': { keys: false },  // static assets
  };
  var TS_NET_SUFFIX = '.ts.net'; // the user's own helper over Tailscale: the pairing token travels here
  var KEY_HEADERS = ['authorization', 'x-goog-api-key', 'api-key', 'x-api-key'];

  var RES = { runTimeoutMs: 120000, maxOutputBytes: 1048576, maxConcurrentRuns: 2, maxConcurrentModelCalls: 2 };
  var inFlightRuns = 0;

  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function enforcing() { try { var s = ls(); return !!(s && s.getItem(FLAG) === 'on'); } catch (e) { return false; } }
  function emit(name, data) { try { Forge.events && Forge.events.emit && Forge.events.emit(name, data); } catch (e) { /* best-effort */ } }
  function deny(code, reason) {
    var err = new Error(reason);
    err.code = code;
    emit('policy:denied', { code: code, reason: reason });
    return err;
  }
  function hostOf(u) {
    var m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#:]+)(:\d+)?/.exec(String(u || ''));
    return m ? m[1].toLowerCase() : null;
  }

  /** Pure egress decision, exported so the tests prove the decision apart from the wrapper. */
  function checkEgress(url, headers) {
    var host = hostOf(url);
    if (!host) return { ok: false, code: 'E_EGRESS_HOST', reason: 'unparseable request url' };
    var rule = EGRESS[host] || (host.slice(-TS_NET_SUFFIX.length) === TS_NET_SUFFIX ? { keys: true } : null);
    if (!rule) return { ok: false, code: 'E_EGRESS_HOST', reason: 'host ' + host + ' is not in the egress policy' };
    var keyBearing = false;
    if (headers && typeof headers === 'object') {
      for (var k in headers) { if (KEY_HEADERS.indexOf(String(k).toLowerCase()) >= 0) { keyBearing = true; break; } }
    }
    if (keyBearing && !rule.keys) return { ok: false, code: 'E_EGRESS_KEYS', reason: 'host ' + host + ' must not receive keys' };
    return { ok: true, host: host, keys: keyBearing };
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

  // ---- wraps (installed immediately, pass-through while the flag is off) ---------------------------------------
  var rawRun = Forge.helper.run;
  Forge.helper.run = function (program, args, cwd, timeout, meta) {
    if (!enforcing()) return rawRun.apply(Forge.helper, arguments);
    return (async function () {
      var b = await executionBoundary('run');
      if (!b.ok) throw deny(b.code, b.reason);
      if (inFlightRuns >= RES.maxConcurrentRuns) throw deny('E_POLICY_CONCURRENCY', 'too many commands in flight (' + inFlightRuns + ' of at most ' + RES.maxConcurrentRuns + '); refuse, not queue');
      var t = typeof timeout === 'number' ? timeout : null;
      var clamped = t == null ? RES.runTimeoutMs / 1000 : Math.min(t, RES.runTimeoutMs / 1000);
      inFlightRuns += 1;
      try {
        var result = await rawRun.call(Forge.helper, program, args, cwd, clamped, meta);
        if (result && typeof result.output === 'string' && result.output.length > RES.maxOutputBytes) {
          result.output = result.output.slice(0, RES.maxOutputBytes);
          result.outputTruncated = true;
          emit('policy:output-truncated', { bytes: RES.maxOutputBytes });
        }
        return result;
      } finally { inFlightRuns -= 1; }
    })();
  };

  var rawCall = Forge.helper.call;
  Forge.helper.call = function (p) {
    var outerArgs = arguments; // an inner async function would shadow these
    if (!enforcing() || HELPER_WRITE_PATHS.indexOf(String(p)) < 0) return rawCall.apply(Forge.helper, outerArgs);
    return (async function () {
      var b = await executionBoundary('helper-write');
      if (!b.ok) throw deny(b.code, b.reason);
      return rawCall.apply(Forge.helper, outerArgs);
    })();
  };

  var project = Forge.brain && Forge.brain.project;
  if (project && typeof project.writeFile === 'function') {
    var rawWrite = project.writeFile, rawDelete = project.deleteFile;
    var guardWrite = function (inner, self, argsLike) {
      if (!enforcing()) return inner.apply(self, argsLike);
      return (async function () {
        var b = await executionBoundary('bridge-write');
        if (!b.ok) throw deny(b.code, b.reason);
        return inner.apply(self, argsLike);
      })();
    };
    project.writeFile = function () { return guardWrite(rawWrite, project, arguments); };
    if (typeof rawDelete === 'function') project.deleteFile = function () { return guardWrite(rawDelete, project, arguments); };
  }

  var api = Object.freeze({
    flag: FLAG,
    enforcing: enforcing,
    enable: function () { try { ls().setItem(FLAG, 'on'); return enforcing(); } catch (e) { return false; } },
    disable: function () { try { ls().setItem(FLAG, 'off'); return !enforcing(); } catch (e) { return false; } },
    capabilityReport: capabilityReport,
    executionBoundary: executionBoundary,
    checkEgress: checkEgress,
    egressHosts: function () { return Object.keys(EGRESS).concat(['*' + TS_NET_SUFFIX]); },
    resources: function () { return JSON.parse(JSON.stringify(RES)); },
    setResources: setResources,
  });
  Forge.policy = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-policy', { layer: 'core', responsibility: 'Capability probe, read/plan-only fail-closed, egress policy and resource policy (ADR-P5-04)', exports: ['Forge.policy'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
