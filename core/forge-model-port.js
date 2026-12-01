// core/forge-model-port.js
// P7 slices 5 and 9c - the page-side wiring for the V6 model gateway, behind localStorage flag forge.model.enforce (off by
// default). Additive: with the flag off nothing is installed and Forge.brainsPorts keeps throwing exactly what it threw
// before, so V5 behaviour is unchanged. With the flag on, a brain port's invoke is answered by the V6 gateway over the
// browser transport, which refuses every host that is not a literal loopback address.
// Slice 9c: the port also reads the model MODE (forge.model.mode). local-only (the default) answers from the gateway alone;
// fallback-online and online-only wrap the gateway in the fallback, whose online side is the Gemini adapter over the online
// transport with the FIXED provider host set. The key is read from settings and never logged, never put in a URL, and never
// written by this file. With no key configured the online side is not built at all, so the wrapper reports the local result
// with the reason why nothing else was tried.
(function (root) {
  'use strict';
  var Forge = root.Forge;
  if (!Forge) return;

  var FLAG = 'forge.model.enforce';
  var KEY_NAME = 'forge.model.onlineKey';
  var MODEL_NAME = 'forge.model.onlineModel';
  var state = { installed: false, reason: 'the flag is off', flag: FLAG, mode: 'local-only', onlineCount: 0 };

  function store() {
    try { return root.localStorage || null; } catch (e) { return null; }
  }

  function enabled() {
    var ls = store();
    if (!ls) return false;
    try { return ls.getItem(FLAG) === 'on'; } catch (e) { return false; }
  }

  /** A settings value, read defensively: a store that throws is a store that says nothing. */
  function readSetting(name) {
    var ls = store();
    if (!ls) return '';
    try {
      var v = ls.getItem(name);
      return typeof v === 'string' ? v.trim() : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * The online side, built only when a key exists. Nothing here logs the key, puts it in a URL, or keeps it anywhere but
   * the adapter's closure; with no key this returns null and the wrapper says so in the result.
   */
  function buildOnline(bundle) {
    var key = readSetting(KEY_NAME);
    if (!key) return null;
    var transport = bundle.createOnlineTransport({ fetchImpl: root.fetch.bind(root) });
    var model = readSetting(MODEL_NAME);
    return bundle.createGeminiAdapter({ transport: transport, apiKey: key, model: model || undefined });
  }

  function install() {
    if (!enabled()) {
      try { delete Forge.modelInvoke; } catch (e) { Forge.modelInvoke = undefined; }
      state = { installed: false, reason: 'the flag is off', flag: FLAG, mode: 'local-only', onlineCount: 0 };
      return state;
    }
    var bundle = root.ForgeV6Model;
    if (!bundle || typeof bundle.createGateway !== 'function' || typeof bundle.createBrowserTransport !== 'function') {
      state = { installed: false, reason: 'core/forge-v6-model.bundle.js is not loaded', flag: FLAG, mode: 'local-only', onlineCount: 0 };
      return state;
    }
    if (typeof root.fetch !== 'function') {
      state = { installed: false, reason: 'this runtime has no fetch, so no local daemon can be reached', flag: FLAG, mode: 'local-only', onlineCount: 0 };
      return state;
    }
    var gateway;
    try {
      gateway = bundle.createGateway({ transport: bundle.createBrowserTransport({ fetchImpl: root.fetch.bind(root) }) });
    } catch (e) {
      state = { installed: false, reason: 'the gateway refused to build: ' + String((e && e.message) || e), flag: FLAG, mode: 'local-only', onlineCount: 0 };
      return state;
    }
    // Slice 9c: the mode decides which path answers. local-only keeps the gateway alone and builds nothing online - no
    // factory, no key read, no transport - so the inertness of that mode is visible here too.
    var mode = 'local-only';
    try { mode = bundle.readMode(store()) || 'local-only'; } catch (e) { mode = 'local-only'; }
    var invoker = gateway;
    if (mode !== 'local-only' && typeof bundle.createFallback === 'function') {
      try {
        invoker = bundle.createFallback({
          gateway: gateway,
          store: store(),
          onlineFactory: function () { return buildOnline(bundle); },
        });
      } catch (e) {
        invoker = gateway;
        mode = 'local-only';
      }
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
      return invoker.invoke({ messages: messages }).then(function (result) {
        try { Forge.events && Forge.events.emit && Forge.events.emit('model:invoke', { state: result && result.state, code: result && result.code }); } catch (e) { /* the event is not the answer */ }
        var via = result && result.via;
        if (via && via.where === 'online') {
          state.onlineCount += 1;
          // The badge and the first-fallback notice, from the strings the model package owns. The event carries them; the
          // page decides where they appear.
          try {
            if (Forge.events && Forge.events.emit && typeof bundle.buildFallbackNotice === 'function') {
              var cause = result.localSkipped === 'online-only' ? 'online-only'
                : (result.localStopped === 'local-down' ? 'local-down' : result.localStopped);
              var notice = bundle.buildFallbackNotice({ cause: cause, provider: via.provider, model: via.model });
              var badge = typeof bundle.badgeLabel === 'function' ? bundle.badgeLabel({ provider: via.provider, model: via.model }) : null;
              Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model });
            }
          } catch (e) { /* the notice is not the answer */ }
        }
        return result;
      });
    };
    state = { installed: true, reason: '', flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0 };
    return state;
  }

  Forge.modelPort = Object.freeze({
    flag: FLAG,
    enabled: enabled,
    install: install,
    status: function () { return state; },
  });

  // Built once at load, so the app reflects its own flag; a failure here leaves V5 untouched.
  try { install(); } catch (e) { state = { installed: false, reason: String((e && e.message) || e), flag: FLAG, mode: 'local-only', onlineCount: 0 }; }
})(typeof window !== 'undefined' ? window : this);
