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
  var WINDOW_NAME = 'forge.model.onlineWindow';
  var OUTPUT_NAME = 'forge.model.onlineMaxOutput';
  var state = { installed: false, reason: 'the flag is off', flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false };

  function store() {
    try { return root.localStorage || null; } catch (e) { return null; }
  }

  function enabled() {
    var ls = store();
    if (!ls) return false;
    try { return ls.getItem(FLAG) === 'on'; } catch (e) { return false; }
  }

  // Slice 9c r3: the badge and the notice, rendered by THIS file. No V5 file is edited: the elements are created here, on
  // the document the page already has, and only when the flag is on. With no document (a test, a worker) nothing renders.
  var ui = { badge: null, notice: null };

  function doc() {
    var d = root.document;
    return d && typeof d.createElement === 'function' && d.body ? d : null;
  }

  function badgeEl() {
    var d = doc();
    if (!d) return null;
    if (ui.badge && ui.badge.parentNode) return ui.badge;
    var el = d.createElement('div');
    el.id = 'forge-model-badge';
    el.setAttribute('data-forge-model-badge', '1');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483001;'
      + 'font:12px/1.4 system-ui,sans-serif;background:#111;color:#fff;padding:4px 8px;border-radius:6px;opacity:.85;'
      + 'pointer-events:none;max-width:60ch';
    d.body.appendChild(el);
    ui.badge = el;
    return el;
  }

  /**
   * Keep the badge clear of the notice on a narrow screen. The notice's height is MEASURED, not assumed: a fixed offset
   * put the badge inside the notice at 380px wide, because the notice wraps to many more lines there than on a desktop.
   * The badge also sits above the notice in paint order, so even a measurement of zero cannot hide it.
   */
  function restack() {
    if (!ui.badge) return;
    var offset = 12;
    if (ui.notice) {
      var h = 0;
      try { h = ui.notice.getBoundingClientRect ? Number(ui.notice.getBoundingClientRect().height) || 0 : 0; } catch (e) { h = 0; }
      offset = h > 0 ? h + 12 : 96;
    }
    try { ui.badge.style.bottom = offset + 'px'; } catch (e) { /* the position is cosmetic */ }
  }

  function noticeEl(notice, provider, cause) {
    var d = doc();
    if (!d) return null;
    if (ui.notice && ui.notice.parentNode) {
      ui.notice.textContent = noticeText(notice, provider, cause);
      return ui.notice;
    }
    var el = d.createElement('div');
    el.id = 'forge-model-notice';
    el.setAttribute('data-forge-model-notice', '1');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;z-index:2147483000;font:12px/1.5 system-ui,sans-serif;'
      + 'background:#fffbe6;color:#111;border:1px solid #e0c96a;padding:8px 10px;border-radius:6px;max-width:52ch;white-space:pre-wrap';
    el.textContent = noticeText(notice, provider, cause);
    var close = d.createElement('button');
    close.type = 'button';
    close.textContent = '\u00d7';
    close.setAttribute('data-forge-model-notice-close', '1');
    close.setAttribute('aria-label', str('notice.close', null, 'Dismiss the online-fallback notice'));
    close.style.cssText = 'float:right;margin-left:8px;border:0;background:transparent;cursor:pointer;font:inherit';
    close.onclick = function () {
      try { el.remove(); } catch (e) { el.parentNode && el.parentNode.removeChild(el); }
      ui.notice = null;
      restack();
    };
    el.appendChild(close);
    d.body.appendChild(el);
    ui.notice = el;
    restack();
    return el;
  }

  /**
   * A string the page can translate. The string table is `ForgeToolStrings` (packages/tool-runtime/strings.js), which the page
   * loads when it loads the tool panel; when it is absent - a page that has not adopted it, or a test - the English fallback is
   * used, so this port never depends on it being there. The language is the same stored key the panel reads.
   */
  function uiLang() {
    // One reader for the whole page: the strings module when it is there (it also knows what to do when the store cannot be read),
    // and the old inline rule when it is not. With a readable preference the two answers are identical.
    try {
      var S = typeof window !== 'undefined' ? /** @type {any} */ (window).ForgeToolStrings : null;
      if (S && typeof S.readLang === 'function') return S.readLang({ getItem: function (k) { return readSetting(k); } });
    } catch (e) { /* fall through to the inline rule */ }
    try { var raw = readSetting('forge.ui.lang'); return raw === 'en' || raw === 'ar' ? raw : 'ar'; } catch (e) { return 'ar'; }
  }
  function str(key, params, fallback) {
    var S = root.ForgeToolStrings;
    if (!S || typeof S.t !== 'function') return fallback;
    try { return S.t(uiLang(), key, params); } catch (e) { return fallback; }
  }
  /**
   * The notice in the page's language. The table's body is complete on its own (what is sent, what is not sent, the free-tier
   * line and the cause), so nothing the English sentence said is dropped when the table is present; without the table the
   * bundle's sentence is used unchanged.
   */
  function noticeText(notice, provider, cause) {
    var S = root.ForgeToolStrings;
    if (!S || typeof S.t !== 'function') return notice.text;
    var lang = uiLang();
    var causeKey = cause === 'online-only' ? 'notice.cause.onlineOnly' : 'notice.cause.down';
    var causeText = '';
    try { causeText = S.t(lang, causeKey); } catch (e) { causeText = ''; }
    try { return S.t(lang, 'notice.body', { provider: provider, cause: causeText }); } catch (e) { return notice.text; }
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
    // The window the request is planned against. Without a value the adapter keeps the conservative profile (3,072 tokens
    // after the output cap), which refuses almost any real turn; a value here is the model's declared or measured window,
    // and it is the caller's claim, not something this file verifies.
    var measured = {};
    var windowTokens = Number(readSetting(WINDOW_NAME));
    if (Number.isFinite(windowTokens) && windowTokens > 0) measured.contextWindow = windowTokens;
    var outputTokens = Number(readSetting(OUTPUT_NAME));
    if (Number.isFinite(outputTokens) && outputTokens > 0) measured.maxOutput = outputTokens;
    return bundle.createGeminiAdapter({
      transport: transport,
      apiKey: key,
      model: model || undefined,
      measured: Object.keys(measured).length ? measured : undefined,
    });
  }

  function install() {
    if (!enabled()) {
      try { delete Forge.modelInvoke; } catch (e) { Forge.modelInvoke = undefined; }
      try { if (ui.badge && ui.badge.parentNode) ui.badge.parentNode.removeChild(ui.badge); } catch (e) { /* nothing drawn */ }
      try { if (ui.notice && ui.notice.parentNode) ui.notice.parentNode.removeChild(ui.notice); } catch (e) { /* nothing drawn */ }
      ui.badge = null; ui.notice = null;
      state = { installed: false, reason: 'the flag is off', flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false };
      return state;
    }
    var bundle = root.ForgeV6Model;
    if (!bundle || typeof bundle.createGateway !== 'function' || typeof bundle.createBrowserTransport !== 'function') {
      state = { installed: false, reason: 'core/forge-v6-model.bundle.js is not loaded', flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false };
      return state;
    }
    if (typeof root.fetch !== 'function') {
      state = { installed: false, reason: 'this runtime has no fetch, so no local daemon can be reached', flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false };
      return state;
    }
    var gateway;
    try {
      gateway = bundle.createGateway({ transport: bundle.createBrowserTransport({ fetchImpl: root.fetch.bind(root) }) });
    } catch (e) {
      state = { installed: false, reason: 'the gateway refused to build: ' + String((e && e.message) || e), flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false };
      return state;
    }
    // Slice 9c: the mode decides which path answers. local-only keeps the gateway alone and builds nothing online - no
    // factory, no key read, no transport - so the inertness of that mode is visible here too.
    // The mode is read ONCE, at install: changing it takes a reload, which is also what makes the mode visible in status().
    var mode = 'local-only';
    try { mode = bundle.readMode(store()) || 'local-only'; } catch (e) { mode = 'local-only'; }
    var invoker = gateway;
    var downgrade = '';
    if (mode !== 'local-only') {
      if (typeof bundle.createFallback === 'function') {
        try {
          invoker = bundle.createFallback({
            gateway: gateway,
            store: store(),
            onlineFactory: function () { return buildOnline(bundle); },
          });
        } catch (e) {
          invoker = gateway;
          downgrade = 'the fallback refused to build (' + String((e && e.message) || e) + '), so this session is local-only';
          mode = 'local-only';
        }
      } else {
        downgrade = 'the bundle has no fallback in it, so this session is local-only even though the mode says ' + mode;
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
      // A call may carry its own deadline: a fix-sized prompt needs minutes, a ping needs seconds, and the request is what
      // knows which it is. Without one the gateway's own deadline applies, as before.
      var asked = call && typeof call.timeoutMs === 'number' && call.timeoutMs > 0 ? { timeoutMs: call.timeoutMs } : {};
      return invoker.invoke(Object.assign({ messages: messages }, asked)).then(function (result) {
        try { Forge.events && Forge.events.emit && Forge.events.emit('model:invoke', { state: result && result.state, code: result && result.code }); } catch (e) { /* the event is not the answer */ }
        var via = result && result.via;
        var cause = result && (result.localSkipped === 'online-only' ? 'online-only'
          : (result.localStopped === 'local-down' ? 'local-down' : result.localStopped));
        if (result && result.state === 'served' && via && via.where === 'online') {
          // Counted answers, not attempts: this only runs when the online side actually served.
          state.onlineCount += 1;
          try {
            if (Forge.events && Forge.events.emit) {
              var badge = str('badge.online', { provider: via.provider }, typeof bundle.badgeLabel === 'function' ? bundle.badgeLabel({ provider: via.provider, model: via.model }) : null);
              // The badge goes with every online answer; the NOTICE (the "what leaves your machine" paragraph) is
              // first-per-session, so it is not repeated on every reply.
              Forge.events.emit('model:served-online', { badge: badge, provider: via.provider, model: via.model, cause: cause });
              if (badge) { var b = badgeEl(); if (b) b.textContent = badge; }
              if (!state.noticeSent && typeof bundle.buildFallbackNotice === 'function') {
                var notice = bundle.buildFallbackNotice({ cause: cause, provider: via.provider, model: via.model });
                state.noticeSent = true;
                noticeEl(notice, via.provider, cause);
                Forge.events.emit('model:fallback', { notice: notice, badge: badge, cause: cause, provider: via.provider, model: via.model });
              }
            }
          } catch (e) { /* the notice is not the answer */ }
        } else if (via && via.where === 'online') {
          // Nothing is drawn for a failed attempt: no badge, no notice. The event carries the code for a page that wants to
          // say something of its own.
          // An online attempt that did not serve: no badge, no "this reply comes from ..." claim. The page is told the
          // attempt failed, with the code, and nothing else.
          state.onlineFailures += 1;
          try {
            if (Forge.events && Forge.events.emit) {
              Forge.events.emit('model:online-failed', { code: (result && result.code) || null, reason: (result && result.reason) || null, cause: cause });
            }
          } catch (e) { /* the event is not the answer */ }
        }
        return result;
      });
    };
    state = { installed: true, reason: downgrade, flag: FLAG, mode: mode, endpoints: gateway.endpoints.length, onlineCount: 0, onlineFailures: 0, noticeSent: false };
    return state;
  }

  Forge.modelPort = Object.freeze({
    flag: FLAG,
    enabled: enabled,
    install: install,
    status: function () { return state; },
  });

  // Built once at load, so the app reflects its own flag; a failure here leaves V5 untouched.
  try { install(); } catch (e) { state = { installed: false, reason: String((e && e.message) || e), flag: FLAG, mode: 'local-only', onlineCount: 0, onlineFailures: 0, noticeSent: false }; }
})(typeof window !== 'undefined' ? window : this);
