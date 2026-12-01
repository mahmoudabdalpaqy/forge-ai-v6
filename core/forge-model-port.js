// core/forge-model-port.js
// P7 slice 5 - the page-side wiring for the V6 model gateway, behind localStorage flag forge.model.enforce (off by
// default). Additive: with the flag off nothing is installed and Forge.brainsPorts keeps throwing exactly what it threw
// before, so V5 behaviour is unchanged. With the flag on, a brain port's invoke is answered by the V6 gateway over the
// browser transport, which refuses every host that is not a literal loopback address - there is no cloud branch here and
// no fallback to install.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) return;

  var FLAG = 'forge.model.enforce';
  var state = { installed: false, reason: 'the flag is off', flag: FLAG };

  function store() {
    try { return root.localStorage || null; } catch (e) { return null; }
  }

  function enabled() {
    var ls = store();
    if (!ls) return false;
    try { return ls.getItem(FLAG) === 'on'; } catch (e) { return false; }
  }

  function install() {
    if (!enabled()) {
      try { delete Forge.modelInvoke; } catch (e) { Forge.modelInvoke = undefined; }
      state = { installed: false, reason: 'the flag is off', flag: FLAG };
      return state;
    }
    var bundle = root.ForgeV6Model;
    if (!bundle || typeof bundle.createGateway !== 'function' || typeof bundle.createBrowserTransport !== 'function') {
      state = { installed: false, reason: 'core/forge-v6-model.bundle.js is not loaded', flag: FLAG };
      return state;
    }
    if (typeof root.fetch !== 'function') {
      state = { installed: false, reason: 'this runtime has no fetch, so no local daemon can be reached', flag: FLAG };
      return state;
    }
    var gateway;
    try {
      gateway = bundle.createGateway({ transport: bundle.createBrowserTransport({ fetchImpl: root.fetch.bind(root) }) });
    } catch (e) {
      state = { installed: false, reason: 'the gateway refused to build: ' + String((e && e.message) || e), flag: FLAG };
      return state;
    }
    Forge.modelInvoke = function (call) {
      // N3: an empty prompt is a caller error, not a request to the daemon.
      if (!call || typeof call.intent !== 'string' || call.intent.trim() === '') {
        throw new Error('model port: an intent is required (this port does not send an empty prompt)');
      }
      var intent = call.intent;
      // N2 (slice 6): a brain port's call carries a role; the prompt says so in one system message and nothing else is
      // invented. The brain's identity stays on the port, not in the model's instructions.
      var messages = [];
      if (typeof call.role === 'string' && call.role.trim() !== '') messages.push({ role: 'system', content: 'You are the ' + call.role + ' brain.' });
      messages.push({ role: 'user', content: intent });
      return gateway.invoke({ messages: messages }).then(function (result) {
        try { Forge.events && Forge.events.emit && Forge.events.emit('model:invoke', { state: result && result.state, code: result && result.code }); } catch (e) { /* the event is not the answer */ }
        return result;
      });
    };
    state = { installed: true, reason: '', flag: FLAG, endpoints: gateway.endpoints.length };
    return state;
  }

  Forge.modelPort = Object.freeze({
    flag: FLAG,
    enabled: enabled,
    install: install,
    status: function () { return state; },
  });

  // Built once at load, so the app reflects its own flag; a failure here leaves V5 untouched.
  try { install(); } catch (e) { state = { installed: false, reason: String((e && e.message) || e), flag: FLAG }; }
})(typeof window !== 'undefined' ? window : this);
