// core/forge-persistence-boot.js
// The app opens its database at boot (slice 2). Until this file existed, the lock, the flush and the second-instance banner
// were mechanism with no user: the banner only appeared when a probe called showSecondInstance. This is the caller.
//
// Failure is fail-open for the shell and fail-closed for storage: if the database cannot open, the app keeps working, nothing
// claims durability, and the reason is named on the window instead of swallowed. A page whose storage broke must still be a
// page that can be used and exported.
(function () {
  'use strict';
  var g = typeof window !== 'undefined' ? window : null;
  if (!g) return;

  function state(on) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showSecondInstance === 'function') R.showSecondInstance(g.document, on);
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  function storageState(db) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showStorageTooSmall === 'function') R.showStorageTooSmall(g.document, !!db && db.storage === 'too-small');
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  function flushState(state) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (R && typeof R.showFlushFailed === 'function') R.showFlushFailed(g.document, !!state);
    } catch (e) { /* a shell without the node is not a reason to fail the open */ }
  }

  // The import gate runs before anything reads the store: a store an import left in a state it could not undo is named, not read.
  function importGate(P) {
    // Everything here is inside the try, including reading localStorage: a blocked or sandboxed store throws on the getter, and a
    // swallow would leave the page with no banner and nothing named. The catch puts up the gate-failed banner.
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      if (!P || typeof P.openImportGate !== 'function') { if (R && typeof R.showImportBlocked === 'function') R.showImportBlocked(g.document, 'gate-failed'); return null; }
      var gate = P.openImportGate(g.localStorage);
      if (R && typeof R.showImportBlocked === 'function') R.showImportBlocked(g.document, gate.blocked ? gate.kind : null);
      return gate;
    } catch (e) {
      try {
        var RT = /** @type {any} */ (g).ForgeToolRuntime;
        if (RT && typeof RT.showImportBlocked === 'function') RT.showImportBlocked(g.document, 'gate-failed');
      } catch (e2) { /* a page with no shell cannot be told; the open still fails closed for storage below */ }
      return null;
    }
  }

  // The import's entry point: the preview is drawn from the same plan the run will apply. Mounted once, after the gate, so a page
  // whose store is blocked still gets its banner and does not get a control that would read a store nobody can explain.
  function mountImport(P, gate) {
    try {
      if (!P || typeof P.mountImportEntry !== 'function') return null;
      if (gate && gate.blocked) return null;
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var t = R && typeof R.shellT === 'function'
        ? function (key, params) { return R.shellT(R.shellLang(g.localStorage), key, params); }
        : function (key) { return key; };
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      return P.mountImportEntry({ doc: g.document, storage: g.localStorage, t: t, lang: lang, store: function () { return /** @type {any} */ (g).ForgeKeyStore || null; } });
    } catch (e) { return null; }
  }

  // The read side: one decision for the page, made from the marker and the store's own answer, and a line in Settings that says which
  // side came out. Nothing here changes what the app reads yet; the decision is what the run will switch on.
  function decideReadSide(P, storeAvailable, store) {
    try {
      var switchOn = P && typeof P.readSwitch === 'function' ? P.readSwitch(g.localStorage) : false;
      var marker = P && typeof P.readMarker === 'function' ? P.readMarker(g.localStorage) : null;
      var verify = P && typeof P.verifyStore === 'function'
        ? P.verifyStore({ storage: g.localStorage, store: store || null, marker: marker })
        : Promise.resolve({ ok: false, reason: 'no-verifier' });
      return verify.then(function (verification) {
        var decided = P && typeof P.chooseReadSide === 'function'
          ? P.chooseReadSide({ switchOn: switchOn, verification: verification, demoted: /** @type {any} */ (g).ForgeReadSideDemoted || null })
          : { side: 'localStorage', reason: 'no-decision' };
        /** @type {any} */ (g).ForgeReadSide = decided;
        var UI = /** @type {any} */ (g).ForgeReadSideUI;
        if (UI && typeof UI.refresh === 'function') UI.refresh();
        return decided;
      }).catch(function () { return { side: 'localStorage', reason: 'decide-failed' }; });
    } catch (e) {
      var fallback = { side: 'localStorage', reason: 'decide-failed' };
      /** @type {any} */ (g).ForgeReadSide = fallback;
      return Promise.resolve(fallback);
    }
  }

  // Bringing the project back from the durable copy, and saying so. A restore that happens without a word is how a person stops
  // trusting every save: they open the app, see their project, and never learn it is last Tuesday's.
  function materialiseProject(P, store) {
    try {
      if (!P || typeof P.materialise !== 'function') return Promise.resolve(null);
      var marker = typeof P.readMarker === 'function' ? P.readMarker(g.localStorage) : null;
      if (!marker) return Promise.resolve(null);
      return P.materialise({ storage: g.localStorage, store: store, marker: marker }).then(function (result) {
        if (!result || result.materialised !== true) return result;
        showRestored(result.at);
        return result;
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  function showRestored(at) {
    try {
      var R = /** @type {any} */ (g).ForgeToolRuntime;
      var lang = R && typeof R.shellLang === 'function' ? R.shellLang(g.localStorage) : 'ar';
      var t = R && typeof R.shellT === 'function' ? function (k, p) { return R.shellT(lang, k, p); } : function (k) { return k; };
      var when = '';
      try { when = at ? new Date(at).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' }) : ''; } catch (e) { when = at ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') : ''; }
      var box = g.document.getElementById('restored');
      if (!box) return;
      var title = box.querySelector('span[data-i18n="shell.restored"]');
      var hint = box.querySelector('span[data-i18n="shell.restored.hint"]');
      if (title) title.textContent = t('shell.restored');
      if (hint) hint.textContent = t('shell.restored.hint', { time: when });
      box.hidden = false;
    } catch (e) { /* a page without the banner still has its project back */ }
  }

  function boot() {
    var P = /** @type {any} */ (g).ForgeV6Persistence;
    if (!P || typeof P.openDatabase !== 'function') return;
    var gate = importGate(P);
    mountImport(P, gate);
    // The Settings block is NOT mounted yet: with nothing able to change where the project is read from, a switch that says the
    // project is read from the old copy reads as broken. It ships with the materialise, when turning it on does something.
    try {
      if (typeof P.openKeyStore === 'function') {
        P.openKeyStore({ indexedDB: /** @type {any} */ (g).indexedDB }).then(function (store) {
          /** @type {any} */ (g).ForgeKeyStore = store;
          return decideReadSide(P, !!(store && store.available === true), store).then(function () {
            return materialiseProject(P, store);
          });
        }).catch(function () { decideReadSide(P, false, null); });
      } else {
        decideReadSide(P, false, null);
      }
    } catch (e) { /* no store is a normal answer, not a reason to fail the open */ }
    var opening;
    try { opening = P.openDatabase({ name: 'forge' }); } catch (err) { /** @type {any} */ (g).ForgePersistenceError = String((err && err.message) || err); return; }
    opening.then(function (db) {
      /** @type {any} */ (g).ForgePersistence = db;
      // The second-instance state is the tab that is open while another window holds the database: read-only, named, waiting.
      state(db.mode === 'read-only');
      storageState(db);
      // Auto-flush failures arrive here too: the listener is on the handle, not on the button that nobody presses.
      if (typeof db.onFlushFailure === 'function') db.onFlushFailure(flushState);
      if (db.whenWritable && typeof db.whenWritable.then === 'function') {
        db.whenWritable.then(function () { state(false); }, function () { /* it stays read-only, and the state stays up */ });
      }
    }, function (err) {
      /** @type {any} */ (g).ForgePersistenceError = String((err && err.message) || err);
    });
  }

  if (g.document && g.document.readyState === 'loading') g.document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
