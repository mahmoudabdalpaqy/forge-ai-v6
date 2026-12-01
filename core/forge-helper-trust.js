// core/forge-helper-trust.js
// Forge V6 P5 slice 3, revised in review round 1 (findings P5-1, P5-2, P5-6, P5-7) - helper trust: origin pinning,
// client-side token expiry, live pairing, emergency stop (ADR-P5-03; threat model T2/T3/T4/T6/T7).
// Additive by construction: this file WRAPS Forge.helper; core/forge-helper-client.js is not edited. Gatekeeping is
// behind localStorage flag forge.helper.trust (off by default; off = V5 pass-through). Page code can flip the flag
// (T1) - but it CANNOT rewrite the pin: the pinned origin and expiry live in this module's closure (P5-6), so
// localStorage tampering cannot move the token's authority to another host. Consequence, stated: after a page reload
// the closure is empty, so a stored token without a live re-pair fails closed (E_HELPER_UNPINNED) - re-pair.
//
// Helper-path classification comes from core/forge-helper-paths.js, the ONE map shared by broker/trust/policy (P5-1):
// estop refuses 'run', 'write' and 'unknown' paths; 'read' stays open (read/plan-only); 'auth' (approve/kill/pair/
// revoke) is the human's channel and is never refused by this layer.
//
// Running-command tracking (P5-2): the wrapped call() learns running ids from EVERY /run response (not only run()'s
// own polling) and drops them on a terminal /run/status or a successful kill, so emergencyStop's kill-all covers
// commands started by direct call('/run') too. Stated limit: commands started before this module loaded, or in a
// previous page session, are unknown to the page (the helper outlives it) - the helper contract
// (docs/HELPER_TRUST.md) requires the helper to answer honestly about what runs.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge || !Forge.helper) throw new Error('Forge helper client must be loaded before core/forge-helper-trust.js');

  var FLAG = 'forge.helper.trust';
  var ESTOP = 'forge.helper.estop'; // timestamp string while the emergency-stop state is active
  var DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // client-side token expiry when the helper exposes none (see pair)

  var h = Forge.helper;
  function classify(p) {
    return Forge.helperPaths && typeof Forge.helperPaths.classify === 'function'
      ? Forge.helperPaths.classify(String(p))
      : { kind: 'unknown', permission: null };
  }
  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function enforcing() { try { var s = ls(); return !!(s && s.getItem(FLAG) === 'on'); } catch (e) { return false; } }
  function emit(name, data) { try { Forge.events && Forge.events.emit && Forge.events.emit(name, data); } catch (e) { /* best-effort */ } }
  function originOf(u) {
    try { if (typeof URL === 'function') { var o = new URL(u).origin; if (typeof o === 'string' && o) return o.toLowerCase(); } } catch (e) { /* fall through to the parser */ }
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+)/.exec(String(u || ''));
    return m ? m[1].toLowerCase() : null;
  }
  function stopped() { try { var s = ls(); return !!(s && s.getItem(ESTOP)); } catch (e) { return false; } }

  function refuse(code, reason) {
    /** @type {any} */ var err = new Error(reason);
    err.code = code;
    emit('helper:trust-denied', { code: code, reason: reason });
    return Promise.reject(err);
  }

  // ---- the pin lives in this closure (P5-6): page code cannot rewrite it ---------------------------------------
  var pinOrigin = null;
  var pinExpiresAt = 0;
  /** The token problem that must keep a call off the network, or null. Fail closed: no pin record means refuse. */
  function tokenProblem() {
    if (!pinOrigin) return { code: 'E_HELPER_UNPINNED', reason: 'the helper token has no paired-origin record in this session; pair again before the token is trusted' };
    if (pinExpiresAt && Date.now() > pinExpiresAt) return { code: 'E_HELPER_TOKEN_EXPIRED', reason: 'the helper token passed its client-side expiry; pair again' };
    if (originOf(h.url()) !== pinOrigin) return { code: 'E_HELPER_ORIGIN', reason: 'the helper URL moved away from the paired origin; the token is not sent there' };
    return null;
  }

  // ---- kill tracking (always on: recording changes nothing, it only makes failures visible) ----------------------
  var killFailures = []; // { id, error, at }
  var running = new Set();
  var rawKill = h.kill;
  h.kill = function (id) {
    return Promise.resolve(rawKill.apply(h, arguments)).then(function (r) {
      running.delete(String(id));
      return r;
    }, function (err) {
      killFailures.push({ id: String(id), error: String((err && err.message) || err), at: Date.now() });
      throw err;
    });
  };

  // ---- pairing records origin + expiry in the closure; the helper's own expiry is read from /info (P5-7) ---------
  var rawCall = h.call;
  var rawPair = h.pair;
  h.pair = function (code) {
    return Promise.resolve(rawPair.apply(h, arguments)).then(async function (r) {
      pinOrigin = originOf(h.url());
      pinExpiresAt = Date.now() + DEFAULT_TTL_MS;
      // The helper contract: /info MAY expose expiresAt / tokenExpiresAt (epoch ms). When it does, the shorter wins.
      try {
        var info = await rawCall.apply(h, ['/info', {}]);
        var helperExp = info && (typeof info.expiresAt === 'number' ? info.expiresAt : (typeof info.tokenExpiresAt === 'number' ? info.tokenExpiresAt : 0));
        if (helperExp > 0) pinExpiresAt = Math.min(pinExpiresAt, helperExp);
      } catch (e) { /* an older helper exposes none: the client-side default stands */ }
      return r;
    });
  };
  var rawDisconnect = h.disconnect;
  h.disconnect = function () {
    return Promise.resolve(rawDisconnect.apply(h, arguments)).then(function (r) {
      pinOrigin = null;
      pinExpiresAt = 0;
      return r;
    });
  };

  // ---- setUrl: never carry a pinned token to another origin (T3) ------------------------------------------------
  var rawSetUrl = h.setUrl;
  h.setUrl = function (u) {
    if (enforcing() && pinOrigin && originOf(u) !== pinOrigin) {
      /** @type {any} */ var err = new Error('refusing to move the helper URL away from the paired origin while a token is pinned to it; disconnect and re-pair against the new address');
      err.code = 'E_HELPER_ORIGIN';
      emit('helper:trust-denied', { code: err.code, reason: err.message });
      throw err;
    }
    return rawSetUrl.apply(h, arguments);
  };

  // ---- call: running-id tracking always; token problems and estop refuse when the flag is on ----------------------
  h.call = function (p) {
    var kind = classify(p).kind;
    if (enforcing() && kind !== 'auth') { // the human's channel is never refused by this layer
      var prob = tokenProblem();
      if (prob) return refuse(prob.code, prob.reason);
      if (stopped() && kind !== 'read') {
        return refuse('E_HELPER_ESTOP', 'emergency stop is active: helper ' + (kind === 'unknown' ? 'unknown-path' : kind) + ' calls are refused (reads stay open); lift it with Forge.helperTrust.liftStop()');
      }
    }
    var outerArgs = arguments;
    var result = rawCall.apply(h, outerArgs);
    // Track running ids from the /run response and drop them on a terminal status (P5-2). Recording only.
    if (String(p) === '/run') {
      return Promise.resolve(result).then(function (res) {
        if (res && res.id != null) running.add(String(res.id));
        return res;
      });
    }
    if (String(p) === '/run/status') {
      var body = outerArgs.length > 1 ? outerArgs[1] : null;
      return Promise.resolve(result).then(function (res) {
        if (res && body && body.id != null && (res.status === 'done' || res.status === 'denied' || res.status === 'skipped')) running.delete(String(body.id));
        return res;
      });
    }
    return result;
  };

  // ---- run: refused while stopped; a kill that fails inside the timeout path surfaces loudly (T4) ---------------
  var rawRun = h.run;
  h.run = function (program) {
    if (enforcing()) {
      var prob = tokenProblem();
      if (prob) return refuse(prob.code, prob.reason);
      if (stopped()) return refuse('E_HELPER_ESTOP', 'emergency stop is active: no commands run until it is lifted');
    }
    if (!enforcing()) return rawRun.apply(h, arguments); // V5 behaviour, untouched
    var before = killFailures.length;
    return Promise.resolve(rawRun.apply(h, arguments)).catch(function (err) {
      var fresh = killFailures.slice(before);
      if (fresh.length) {
        /** @type {any} */ var loud = new Error('the command did not finish AND killing its process FAILED on the helper ('
          + fresh.map(function (f) { return f.id + ': ' + f.error; }).join('; ')
          + '); the process may still be running. Original message: ' + String((err && err.message) || err));
        loud.code = 'E_HELPER_KILL_FAILED';
        loud.killFailures = fresh;
        emit('helper:estop-kill-failed', { failures: fresh });
        throw loud;
      }
      throw err;
    });
  };

  // ---- live pairing: a token in localStorage is not pairing ------------------------------------------------------
  async function paired() {
    try {
      // Consistency with what the app will actually do (review round 2): while this layer enforces, a token it would
      // refuse (unpinned after a reload, expired, origin moved) is NOT a paired helper, whatever the helper answers.
      if (enforcing() && tokenProblem()) return false;
      if (!(await h.ping())) return false; // live GET /health
      await rawCall.apply(h, ['/info', {}]); // live, token-carrying: proves the helper accepts this token right now
      return true;
    } catch (e) { return false; }
  }

  // ---- emergency stop: refuse state first, then kill every tracked running id, loudly on any failure -------------
  h.onApproval(function (a) { if (a && a.id != null) running.add(String(a.id)); });
  h.onApprovalResolved(function (r) { if (r && r.id != null) running.delete(String(r.id)); });

  async function emergencyStop() {
    try { var s = ls(); if (s) s.setItem(ESTOP, String(Date.now())); } catch (e) {}
    emit('helper:emergency-stop', { at: Date.now() });
    var killed = [], failed = [];
    for (var id of Array.from(running)) {
      try { await h.kill(id); killed.push(id); running.delete(id); }
      catch (e) { failed.push({ id: id, error: String((e && e.message) || e) }); }
    }
    var report = { killed: killed, failed: failed, runningSeen: killed.length + failed.length };
    if (failed.length) {
      /** @type {any} */ var err = new Error('emergency stop: ' + failed.length + ' kill(s) FAILED; these processes may still be running on the helper: '
        + failed.map(function (f) { return f.id + ' (' + f.error + ')'; }).join(', '));
      err.code = 'E_HELPER_KILL_FAILED';
      err.report = report;
      emit('helper:estop-kill-failed', { failures: failed });
      throw err;
    }
    return report;
  }
  // liftStop is page-callable and unauthenticated ON PURPOSE: everything in-page is (T1). The threat model says so.
  function liftStop() { try { var s = ls(); if (s) s.removeItem(ESTOP); return !stopped(); } catch (e) { return false; } }

  var api = Object.freeze({
    flag: FLAG,
    enforcing: enforcing,
    enable: function () { try { ls().setItem(FLAG, 'on'); return enforcing(); } catch (e) { return false; } },
    disable: function () { try { ls().setItem(FLAG, 'off'); return !enforcing(); } catch (e) { return false; } },
    paired: paired,
    pinnedOrigin: function () { return pinOrigin; },
    tokenExpiresAt: function () { return pinExpiresAt || null; },
    tokenProblem: tokenProblem,
    stopped: stopped,
    emergencyStop: emergencyStop,
    liftStop: liftStop,
    runningIds: function () { return Array.from(running); },
    killFailures: function () { return killFailures.slice(); },
    defaultTtlMs: DEFAULT_TTL_MS,
  });
  Forge.helperTrust = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-helper-trust', { layer: 'core', responsibility: 'Helper trust wrapper: closure-pinned origin, token expiry, live pairing, emergency stop with loud kill failures, running-id tracking (ADR-P5-03)', exports: ['Forge.helperTrust'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
