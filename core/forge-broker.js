// core/forge-broker.js
// Forge V6 P4 slice 5 - the Policy Broker in front of the tool registry (ADR-P4-03).
// Additive by construction: this file wraps the existing Forge.tools.run, it does not edit core/forge-tools.js or any
// tool module. Off by default (localStorage flag forge.broker.enforce), and off means the wrapper calls straight through,
// so V5 behaviour is unchanged until someone turns it on.
// Fail closed when it is on: an unknown tool, a missing guard, a guard that throws, or any answer that is not ok:true is a
// refusal, and a refused call never reaches the tool's own implementation.
(function (root) {
  'use strict';

  var Forge = root.Forge;
  if (!Forge || !Forge.tools) throw new Error('Forge core must be loaded before core/forge-broker.js');

  var FLAG = 'forge.broker.enforce';
  // The identity the guard decides for on behalf of a tool call. Tools are not brains, so they get one stable name.
  var DECIDER = 'forge.tools';
  // risk -> permission. read/write/run are the only risks the V5 registry declares (core/forge-tools.js RISKS).
  var RISK_PERMISSION = { read: 'file.read', write: 'file.write', run: 'terminal.execute' };

  function flagValue() {
    try {
      var ls = root.localStorage;
      return ls && typeof ls.getItem === 'function' ? ls.getItem(FLAG) : null;
    } catch (e) { return null; }
  }
  function enforcing() { return flagValue() === 'on'; }

  function permissionFor(toolId) {
    var t = Forge.tools.get(toolId);
    if (!t) return null;
    return RISK_PERMISSION[t.risk] || ('tool.' + t.id);
  }

  /**
   * One decision for one tool call. Never throws: every failure is a refusal with a code.
   * @param {string} toolId
   * @param {any} [args]
   */
  function decide(toolId, args) {
    var t = Forge.tools.get(toolId);
    if (!t) return { allowed: false, code: 'E_BROKER_UNKNOWN_TOOL', reason: 'unknown tool: ' + String(toolId) };
    var guard = Forge.brain && Forge.brain.permissions;
    if (!guard || typeof guard.authorize !== 'function') {
      return { allowed: false, code: 'E_BROKER_NO_GUARD', reason: 'no policy guard in this runtime, so no tool call is authorised' };
    }
    var permission = permissionFor(toolId);
    if (!permission) return { allowed: false, code: 'E_BROKER_NO_PERMISSION', reason: 'no permission maps to tool ' + String(toolId) };
    var ctx = { action: 'tool.run', target: String(toolId) };
    if (args && typeof args === 'object' && typeof args.path === 'string') ctx.path = args.path;
    var res;
    try { res = guard.authorize(DECIDER, permission, ctx); }
    catch (e) { return { allowed: false, code: 'E_BROKER_GUARD_THREW', permission: permission, reason: 'policy guard threw: ' + String((e && e.message) || e) }; }
    if (!res || res.ok !== true) {
      return { allowed: false, code: 'E_BROKER_DENIED', permission: permission, reason: (res && res.reason) || ('policy guard refused ' + permission) };
    }
    return { allowed: true, permission: permission };
  }

  var originalRun = Forge.tools.run;
  var originalRegister = Forge.tools.register;
  var installed = false;

  function refusal(id, d) {
    try { Forge.events && Forge.events.emit && Forge.events.emit('broker:tool-denied', { tool: id, code: d.code, reason: d.reason }); } catch (e) {}
    return { ok: false, tool: id, error: 'blocked by the policy broker: ' + d.reason, code: d.code };
  }

  // Slice 6: the decision lives INSIDE each tool's own run, wrapped at registration time. This file loads before every
  // tool module (index.html order), so every tool registers through here, and Forge.tools.get(id).run, a reference
  // captured earlier from Forge.tools.run, and Forge.tools.run itself all reach the same guarded function.
  function guardedRun(id, innerRun) {
    return function guarded() {
      if (enforcing()) {
        var d = decide(id, arguments[0]);
        if (!d.allowed) throw new Error(refusal(id, d).error);
      }
      return innerRun.apply(this, arguments);
    };
  }

  function install() {
    if (installed) return Forge.tools.run;
    installed = true;
    Forge.tools.register = function (def) {
      if (def && typeof def === 'object' && typeof def.run === 'function' && typeof def.id === 'string') {
        def = Object.assign({}, def, { run: guardedRun(def.id, def.run) });
      }
      return originalRegister.call(Forge.tools, def);
    };
    // Forge.tools.run keeps one job: an unknown tool is refused with a code, and a refusal comes back as the structured
    // result the app already understands (the guarded run throws, and the registry turns a throw into ok:false).
    Forge.tools.run = async function (id, args) {
      if (enforcing() && !Forge.tools.get(id)) return refusal(id, decide(id, args));
      var res = await originalRun.call(Forge.tools, id, args);
      if (res && res.ok === false && typeof res.error === 'string' && res.error.indexOf('blocked by the policy broker') === 0) {
        res.code = 'E_BROKER_DENIED';
      }
      return res;
    };
    return Forge.tools.run;
  }

  // Documented on/off and a minimal grants path, so on-mode is usable (docs/BROKER.md).
  function setEnforce(on) {
    try { root.localStorage.setItem(FLAG, on ? 'on' : 'off'); return enforcing() === !!on; } catch (e) { return false; }
  }
  function guardApi() { var g = Forge.brain && Forge.brain.permissions; return g && typeof g.grantPermission === 'function' ? g : null; }

  // ---- P5 slice 2: the rest of the execution surface goes through the same decision point -------------------------
  var LIFECYCLE_KEY = 'forge.broker.grant.lifecycle';
  // P5 review round 1 (P5-1): the helper-path classification lives in ONE place, core/forge-helper-paths.js, shared
  // by broker/trust/policy. Unknown path -> refuse (fail closed). 'auth' kind (approve/kill/pair/revoke) is the
  // human's channel: it passes through unbrokered, exactly like the approve/kill methods.
  function permissionForHelperPath(p) {
    var c = Forge.helperPaths && typeof Forge.helperPaths.classify === 'function' ? Forge.helperPaths.classify(String(p)) : { kind: 'unknown', permission: null };
    return c.permission;
  }
  function helperPathKind(p) {
    return Forge.helperPaths && typeof Forge.helperPaths.classify === 'function' ? Forge.helperPaths.classify(String(p)).kind : 'unknown';
  }
  /** One guard decision for an arbitrary permission; never throws. */
  function decidePermission(permission, target) {
    var guard = Forge.brain && Forge.brain.permissions;
    if (!guard || typeof guard.authorize !== 'function') return { allowed: false, code: 'E_BROKER_NO_GUARD', reason: 'no policy guard in this runtime' };
    var res;
    try { res = guard.authorize(DECIDER, permission, { action: 'execute', target: String(target || permission) }); }
    catch (e) { return { allowed: false, code: 'E_BROKER_GUARD_THREW', reason: 'policy guard threw: ' + String((e && e.message) || e) }; }
    if (!res || res.ok !== true) return { allowed: false, code: 'E_BROKER_DENIED', permission: permission, reason: (res && res.reason) || ('policy guard refused ' + permission) };
    return { allowed: true, permission: permission };
  }
  function helperBlocked(kind, detail) {
    /** @type {any} */ var err = new Error('blocked by the policy broker: ' + detail);
    err.code = 'E_BROKER_DENIED';
    try { Forge.events && Forge.events.emit && Forge.events.emit('broker:tool-denied', { tool: 'helper:' + kind, reason: detail }); } catch (e) {}
    return Promise.reject(err);
  }
  /** Wrap the helper client's effect methods. approve/kill/disconnect stay the human's channel (slice 3 hardens it). */
  function wrapHelper() {
    var h = Forge.helper;
    if (!h || h.__brokerWrapped) return;
    var call = h.call, run = h.run;
    h.call = function (p, body) {
      if (enforcing()) {
        var kind = helperPathKind(p);
        if (kind === 'unknown') return helperBlocked('call', 'unknown helper path ' + String(p));
        if (kind !== 'auth') { // the human's channel (approve/kill/pair/revoke) is never brokered
          var d = decidePermission(permissionForHelperPath(p), String(p));
          if (!d.allowed) return helperBlocked('call', d.reason);
        }
      }
      return call.apply(h, arguments);
    };
    h.run = function (program) {
      if (enforcing()) {
        var d = decidePermission('terminal.execute', String(program));
        if (!d.allowed) return helperBlocked('run', d.reason);
      }
      return run.apply(h, arguments);
    };
    h.__brokerWrapped = true;
  }
  /** Wrap the model gateway: model.invoke is a guard permission already. */
  function wrapModels() {
    var m = Forge.models;
    if (!m || m.__brokerWrapped || typeof m.invoke !== 'function') return;
    var invoke = m.invoke;
    m.invoke = function (req) {
      if (enforcing()) {
        var d = decidePermission('model.invoke', (req && (req.model || req.providerId)) || 'model');
        if (!d.allowed) return Promise.reject(Object.assign(new Error('blocked by the policy broker: ' + d.reason), { code: 'E_BROKER_DENIED' }));
      }
      return invoke.apply(m, arguments);
    };
    m.__brokerWrapped = true;
  }
  var LIFECYCLE_EFFECTS = ['initialize', 'activate', 'pause', 'resume', 'disable', 'reset', 'dispose', 'recover', 'enqueueTask', 'cancelTask', 'runWithContext'];
  function lifecycleGranted() {
    try { var ls = root.localStorage; return ls && ls.getItem(LIFECYCLE_KEY) === 'on'; } catch (e) { return false; }
  }
  /** Wrap the manager's lifecycle effects behind a broker-local grant (the V5 guard has no lifecycle permission class). */
  function wrapManager() {
    var mgr = Forge.brain && Forge.brain.manager;
    if (!mgr || mgr.__brokerWrapped) return;
    LIFECYCLE_EFFECTS.forEach(function (name) {
      if (typeof mgr[name] !== 'function') return;
      var fn = mgr[name];
      mgr[name] = function () {
        if (enforcing() && !lifecycleGranted()) {
          return Promise.reject(Object.assign(new Error('blocked by the policy broker: brain lifecycle ' + name + ' needs Forge.broker.grantLifecycle(true)'), { code: 'E_BROKER_LIFECYCLE' }));
        }
        return fn.apply(mgr, arguments);
      };
    });
    mgr.__brokerWrapped = true;
  }
  function grantLifecycle(on) {
    try { root.localStorage.setItem(LIFECYCLE_KEY, on ? 'on' : 'off'); return lifecycleGranted() === !!on; } catch (e) { return false; }
  }
  function grant(permission) {
    var g = guardApi();
    if (!g) return { ok: false, error: 'no policy guard in this runtime' };
    if (Object.keys(RISK_PERMISSION).map(function (k) { return RISK_PERMISSION[k]; }).indexOf(permission) < 0) {
      return { ok: false, error: 'only ' + Object.keys(RISK_PERMISSION).map(function (k) { return RISK_PERMISSION[k]; }).join(', ') + ' can be granted to tools' };
    }
    return g.grantPermission(DECIDER, permission, { actor: 'system' });
  }
  function status() {
    var ids = Forge.tools.all().map(function (t) { return t.id; });
    var allowed = ids.filter(function (id) { return decide(id).allowed; });
    return { enforcing: enforcing(), tools: ids.length, allowed: allowed.length, flag: FLAG };
  }

  install();
  // Wrap the rest of the censused execution surface. Each wrapper is a no-op pass-through while the flag is off, so V5
  // behaviour is unchanged by default, exactly like the tool wrapper. This file loads BEFORE the helper client, the
  // model gateway and the brain manager (index.html order), so the wraps run once everything is loaded - on
  // DOMContentLoaded in the app, and Forge.broker.wrapAll() lets a runtime that never fires it (tests) do the same.
  function wrapAll() {
    try { wrapHelper(); } catch (e) {}
    try { wrapModels(); } catch (e) {}
    try { wrapManager(); } catch (e) {}
  }
  if (root.document && typeof root.document.addEventListener === 'function') {
    root.document.addEventListener('DOMContentLoaded', wrapAll);
  }
  if (root.document && root.document.readyState && root.document.readyState !== 'loading') wrapAll();

  Forge.broker = Object.freeze({
    flag: FLAG,
    deciderBrainId: DECIDER,
    enforcing: enforcing,
    decide: decide,
    permissionFor: permissionFor,
    install: install,
    enable: function () { return setEnforce(true); },
    disable: function () { return setEnforce(false); },
    grant: grant,
    status: status,
    decidePermission: decidePermission,
    permissionForHelperPath: permissionForHelperPath,
    grantLifecycle: grantLifecycle,
    lifecycleGranted: lifecycleGranted,
    wrapHelper: wrapHelper,
    wrapModels: wrapModels,
    wrapManager: wrapManager,
    wrapAll: wrapAll,
    // Stated limit: a tool registered BEFORE this file loads (none today: index.html loads it first) is not wrapped,
    // and a script that captured the unwrapped Forge.tools.register before this file loaded could register around it.
    wrapped: function () { return installed; },
  });
})(typeof window !== 'undefined' ? window : this);
