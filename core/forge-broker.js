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
  var installed = false;

  function install() {
    if (installed) return Forge.tools.run;
    installed = true;
    Forge.tools.run = async function (id, args) {
      if (enforcing()) {
        var d = decide(id, args);
        if (!d.allowed) {
          try { Forge.events && Forge.events.emit && Forge.events.emit('broker:tool-denied', { tool: id, code: d.code, reason: d.reason }); } catch (e) {}
          return { ok: false, tool: id, error: 'blocked by the policy broker: ' + d.reason, code: d.code };
        }
      }
      return originalRun.call(Forge.tools, id, args);
    };
    return Forge.tools.run;
  }

  install();

  Forge.broker = Object.freeze({
    flag: FLAG,
    deciderBrainId: DECIDER,
    enforcing: enforcing,
    decide: decide,
    permissionFor: permissionFor,
    install: install,
    // Stated limit: a caller that captured Forge.tools.run before this file loaded, or that calls a tool's own run
    // through Forge.tools.get(id).run, is not routed through here.
    wrapped: function () { return installed; },
  });
})(typeof window !== 'undefined' ? window : this);
