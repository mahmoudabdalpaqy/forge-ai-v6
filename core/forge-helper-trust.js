// core/forge-helper-trust.js
// Forge V6 P5 slice 3 - helper trust: origin pinning, client-side token expiry, live pairing, emergency stop
// (ADR-P5-03; threat model T2/T3/T4/T6/T7).
// Additive by construction: this file WRAPS Forge.helper; core/forge-helper-client.js is not edited. Everything here
// is behind localStorage flag forge.helper.trust (off by default), so V5 behaviour is unchanged until it is on -
// the same tripwire pattern as the broker, and page code can flip the flag (T1; docs/BROKER.md says so for both).
//
// What each piece does when the flag is ON:
// - Origin pinning (T3): pair() records the helper origin; setUrl() to another origin while a token is pinned
//   refuses, and every token-carrying call checks the CURRENT url against the pinned origin before the network is
//   touched, so even direct localStorage tampering does not get the token sent elsewhere.
// - Client-side token expiry: pair() records an expiry (the helper's expiresAt if it issues one, else a client-side
//   default TTL). An expired token is never sent; the call refuses with E_HELPER_TOKEN_EXPIRED.
// - Live pairing (design review change 5): Forge.helperTrust.paired() is a LIVE health + token-accepting info call,
//   never !!token.
// - Emergency stop (T4): Forge.helperTrust.emergencyStop() sets a stopped state that refuses every run and every
//   helper write path (reads stay open: read/plan-only), then kills every running command id the page has seen.
//   A FAILED kill is never reported as success and never as "cancelled": emergencyStop rejects with
//   E_HELPER_KILL_FAILED naming the ids, and a kill that fails inside run()'s own timeout path turns the quiet
//   "command cancelled" into a loud E_HELPER_KILL_FAILED. approve() and kill() themselves stay open always - the
//   stop button is never refused. Page unload does not cancel a running command (the helper outlives the page);
//   stated as a limit.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge || !Forge.helper) throw new Error('Forge helper client must be loaded before core/forge-helper-trust.js');

  var FLAG = 'forge.helper.trust';
  var META = 'forge.helper.token.meta';   // JSON { origin, expiresAt } written by the wrapped pair()
  var ESTOP = 'forge.helper.estop';       // timestamp string while the emergency-stop state is active
  var DEFAULT_TTL_MS = 12 * 60 * 60 * 1000; // client-side token expiry when the helper does not issue one
  var WRITE_PATHS = ['/fs/write', '/fs/undo']; // helper paths that write; refused while stopped. Reads stay open.

  var h = Forge.helper;
  function ls() { try { return root.localStorage; } catch (e) { return null; } }
  function flagValue() { var s = ls(); return s && typeof s.getItem === 'function' ? s.getItem(FLAG) : null; }
  function enforcing() { return flagValue() === 'on'; }
  function emit(name, data) { try { Forge.events && Forge.events.emit && Forge.events.emit(name, data); } catch (e) { /* event bus is best-effort */ } }
  function originOf(u) {
    try { if (typeof URL === 'function') { var o = new URL(u).origin; if (typeof o === 'string' && o) return o.toLowerCase(); } } catch (e) { /* fall through to the parser */ }
    var m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]+)/.exec(String(u || ''));
    return m ? m[1].toLowerCase() : null;
  }
  function meta() { try { return JSON.parse((ls() && ls().getItem(META)) || 'null'); } catch (e) { return null; } }
  function stopped() { try { var s = ls(); return !!(s && s.getItem(ESTOP)); } catch (e) { return false; } }

  function refuse(code, reason) {
    var err = new Error(reason);
    err.code = code;
    emit('helper:trust-denied', { code: code, reason: reason });
    return Promise.reject(err);
  }

  /** The token problem that must keep a call off the network, or null. Fail closed: no pin record means refuse. */
  function tokenProblem() {
    var m = meta();
    if (!m || !m.origin) return { code: 'E_HELPER_UNPINNED', reason: 'the helper token has no paired-origin record; pair again before the token is trusted' };
    if (m.expiresAt && Date.now() > m.expiresAt) return { code: 'E_HELPER_TOKEN_EXPIRED', reason: 'the helper token passed its client-side expiry; pair again' };
    if (originOf(h.url()) !== m.origin) return { code: 'E_HELPER_ORIGIN', reason: 'the helper URL moved away from the paired origin; the token is not sent there' };
    return null;
  }

  // ---- kill failure tracking (always on: recording changes nothing, it only makes failures visible) -------------
  var killFailures = []; // { id, error, at }
  var rawKill = h.kill;
  h.kill = function (id) {
    return Promise.resolve(rawKill.apply(h, arguments)).catch(function (err) {
      killFailures.push({ id: String(id), error: String((err && err.message) || err), at: Date.now() });
      throw err;
    });
  };

  // ---- pairing records origin + expiry -------------------------------------------------------------------------
  var rawPair = h.pair;
  h.pair = function (code) {
    return Promise.resolve(rawPair.apply(h, arguments)).then(function (r) {
      var s = ls();
      if (s) {
        var exp = Date.now() + DEFAULT_TTL_MS;
        try { s.setItem(META, JSON.stringify({ origin: originOf(h.url()), expiresAt: exp })); } catch (e) { /* private mode: pinning cannot work, tokenProblem fails closed when enforcing */ }
      }
      return r;
    });
  };
  var rawDisconnect = h.disconnect;
  h.disconnect = function () {
    return Promise.resolve(rawDisconnect.apply(h, arguments)).then(function (r) {
      try { var s = ls(); if (s) s.removeItem(META); } catch (e) {}
      return r;
    });
  };

  // ---- setUrl: never carry a pinned token to another origin (T3) ------------------------------------------------
  var rawSetUrl = h.setUrl;
  h.setUrl = function (u) {
    if (enforcing()) {
      var m = meta();
      if (m && m.origin && originOf(u) !== m.origin) {
        var err = new Error('refusing to move the helper URL away from the paired origin while a token is pinned to it; disconnect and re-pair against the new address');
        err.code = 'E_HELPER_ORIGIN';
        emit('helper:trust-denied', { code: err.code, reason: err.message });
        throw err;
      }
    }
    return rawSetUrl.apply(h, arguments);
  };

  // ---- call: token problems and the stopped state keep effects off the network ---------------------------------
  var rawCall = h.call;
  h.call = function (p) {
    if (enforcing()) {
      var prob = tokenProblem();
      if (prob) return refuse(prob.code, prob.reason);
      if (stopped() && WRITE_PATHS.indexOf(String(p)) >= 0) {
        return refuse('E_HELPER_ESTOP', 'emergency stop is active: helper writes are refused (reads stay open); lift it with Forge.helperTrust.liftStop()');
      }
    }
    return rawCall.apply(h, arguments);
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
        var loud = new Error('the command did not finish AND killing its process FAILED on the helper ('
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
      if (!(await h.ping())) return false; // live GET /health
      await rawCall.apply(h, ['/info', {}]); // live, token-carrying: proves the helper accepts this token right now
      return true;
    } catch (e) { return false; }
  }

  // ---- emergency stop: refuse state first, then kill everything seen running, loudly on any failure -------------
  var running = new Set();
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
      var err = new Error('emergency stop: ' + failed.length + ' kill(s) FAILED; these processes may still be running on the helper: '
        + failed.map(function (f) { return f.id + ' (' + f.error + ')'; }).join(', '));
      err.code = 'E_HELPER_KILL_FAILED';
      err.report = report;
      emit('helper:estop-kill-failed', { failures: failed });
      throw err;
    }
    return report;
  }
  function liftStop() { try { var s = ls(); if (s) s.removeItem(ESTOP); return !stopped(); } catch (e) { return false; } }

  var api = Object.freeze({
    flag: FLAG,
    enforcing: enforcing,
    enable: function () { try { ls().setItem(FLAG, 'on'); return enforcing(); } catch (e) { return false; } },
    disable: function () { try { ls().setItem(FLAG, 'off'); return !enforcing(); } catch (e) { return false; } },
    paired: paired,
    pinnedOrigin: function () { var m = meta(); return (m && m.origin) || null; },
    tokenProblem: tokenProblem,
    stopped: stopped,
    emergencyStop: emergencyStop,
    liftStop: liftStop,
    runningIds: function () { return Array.from(running); },
    killFailures: function () { return killFailures.slice(); },
    defaultTtlMs: DEFAULT_TTL_MS,
  });
  Forge.helperTrust = api;
  if (Forge.modules && Forge.modules.register) Forge.modules.register('core/forge-helper-trust', { layer: 'core', responsibility: 'Helper trust wrapper: origin pinning, token expiry, live pairing, emergency stop with loud kill failures (ADR-P5-03)', exports: ['Forge.helperTrust'] });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
